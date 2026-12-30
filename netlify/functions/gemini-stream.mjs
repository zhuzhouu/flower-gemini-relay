import {
  geminiApiKeys,
  missingKeysMessage,
  readEnvironment,
  SIMPLIFIED_CHINESE_INSTRUCTION,
  shouldTryNextKey,
} from "../lib/gemini-keys.mjs";

const jsonHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}

export default async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }
  if (request.method !== "POST") {
    return json({ ok: false, error: "只支持 POST" }, 405);
  }

  const apiKeys = geminiApiKeys();
  if (apiKeys.length === 0) {
    return json({ ok: false, error: missingKeysMessage() }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "请求不是有效 JSON" }, 400);
  }

  const prompt = String(body.prompt || "").trim();
  const contents = Array.isArray(body.contents) ? body.contents : null;
  if (!contents && !prompt) {
    return json({ ok: false, error: "contents 或 prompt 不能为空" }, 400);
  }

  const requestedModel = String(body.model || "").trim();
  const allowedModels = new Set([
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
  ]);
  const configuredModel =
    readEnvironment("GEMINI_MODEL") || "gemini-3.5-flash-lite";
  const model = allowedModels.has(requestedModel) ? requestedModel : configuredModel;
  const apiVersion = model === "gemini-3.8-flash" ? "v1" : "v1beta";

  const generationBody = {
    systemInstruction: {
      parts: [{ text: SIMPLIFIED_CHINESE_INSTRUCTION }],
    },
    contents: contents || [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: Math.min(
        8192,
        Math.max(32, Number(body.maxOutputTokens) || 512),
      ),
    },
  };
  if (model === "gemini-3.8-flash") {
    generationBody.generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }
  if (body.useSearch !== false) {
    generationBody.tools = [{ google_search: {} }];
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const heartbeat = setInterval(() => {
        controller.enqueue(encoder.encode(": keep-alive\n\n"));
      }, 10000);
      try {
        // 立刻发出心跳，避免 Netlify 在 3.8 生成首块前判定连接不活跃。
        controller.enqueue(encoder.encode(": connected\n\n"));
        let upstream = null;
        let lastErrorData = null;
        let lastErrorStatus = 502;
        for (let index = 0; index < apiKeys.length; index += 1) {
          const endpoint =
            "https://generativelanguage.googleapis.com/" +
            apiVersion +
            "/models/" +
            encodeURIComponent(model) +
            ":streamGenerateContent?alt=sse&key=" +
            encodeURIComponent(apiKeys[index]);
          upstream = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(generationBody),
            signal: AbortSignal.timeout(120000),
          });
          if (upstream.ok) break;

          lastErrorData = null;
          lastErrorStatus = upstream.status;
          try {
            lastErrorData = await upstream.json();
          } catch {}
          const errorMessage =
            lastErrorData?.error?.message ||
            `Gemini HTTP ${upstream.status}`;
          const hasNextKey = index + 1 < apiKeys.length;
          if (!hasNextKey || !shouldTryNextKey(upstream.status, errorMessage)) {
            upstream = null;
            break;
          }
          upstream = null;
        }
        if (!upstream) {
          controller.enqueue(
            encoder.encode(
              "event: error\ndata: " +
                JSON.stringify({
                  ok: false,
                  model,
                  error:
                    lastErrorData?.error?.message ||
                    `Gemini HTTP ${lastErrorStatus}`,
                  status: lastErrorStatus,
                  details: lastErrorData?.error?.details || null,
                }) +
                "\n\n",
            ),
          );
          return;
        }
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
      } catch (error) {
        controller.enqueue(
          encoder.encode(
            "event: error\ndata: " +
              JSON.stringify({
                ok: false,
                model,
                error:
                  error?.name === "TimeoutError"
                    ? "Gemini 流式请求超时"
                    : String(error?.message || error),
              }) +
              "\n\n",
          ),
        );
      } finally {
        clearInterval(heartbeat);
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
      "X-Gemini-Model": model,
    },
  });
};

export const config = {
  path: "/api/gemini-stream",
  maxDuration: 120,
};
