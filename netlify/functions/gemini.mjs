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
    return json({ ok: false, error: "prompt 不能为空" }, 400);
  }

  const requestedModel = String(body.model || "").trim();
  const allowedModels = new Set([
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
  ]);
  const configuredModel =
    readEnvironment("GEMINI_MODEL") || "gemini-3.5-flash-lite";
  const model = allowedModels.has(requestedModel) ? requestedModel : configuredModel;
  const started = Date.now();

  try {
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
    if (body.useSearch !== false) {
      generationBody.tools = [{ google_search: {} }];
    }
    let upstream = null;
    let data = null;
    for (let index = 0; index < apiKeys.length; index += 1) {
      const endpoint =
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) +
        ":generateContent?key=" +
        encodeURIComponent(apiKeys[index]);
      upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(generationBody),
        signal: AbortSignal.timeout(45000),
      });
      data = await upstream.json();
      if (upstream.ok) break;

      const errorMessage =
        data?.error?.message || `Gemini HTTP ${upstream.status}`;
      const hasNextKey = index + 1 < apiKeys.length;
      if (!hasNextKey || !shouldTryNextKey(upstream.status, errorMessage)) {
        return json(
          {
            ok: false,
            error: errorMessage,
            status: upstream.status,
            details: data?.error?.details || null,
            latencyMs: Date.now() - started,
          },
          502,
        );
      }
    }
    const text =
      data?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || "")
        .join("") || "";
    const grounding = data?.candidates?.[0]?.groundingMetadata || null;
    const sources = (grounding?.groundingChunks || [])
      .map((chunk) => chunk?.web)
      .filter((web) => web?.uri)
      .map((web) => ({
        title: web.title || web.domain || web.uri,
        uri: web.uri,
      }));
    return json({
      ok: true,
      model,
      text,
      sources,
      grounding,
      latencyMs: Date.now() - started,
      usage: data.usageMetadata || null,
    });
  } catch (error) {
    return json(
      {
        ok: false,
        error:
          error?.name === "TimeoutError"
            ? "Gemini 请求超过 8 秒"
            : String(error?.message || error),
        latencyMs: Date.now() - started,
      },
      504,
    );
  }
};

export const config = {
  path: "/api/gemini",
  maxDuration: 60,
};
