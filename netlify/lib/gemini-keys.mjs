const API_KEY_ENV_NAMES = ["GEMINI_API_KEY", "GEMINI_API_KEY_2"];

export function readEnvironment(name) {
  const netlifyValue =
    typeof Netlify !== "undefined" && Netlify.env
      ? Netlify.env.get(name)
      : "";
  return netlifyValue || globalThis.process?.env?.[name] || "";
}

export function geminiApiKeys() {
  return API_KEY_ENV_NAMES.map(readEnvironment)
    .map((value) => String(value || "").trim())
    .filter(Boolean);
}

export function shouldTryNextKey(status, message) {
  if (status === 429) return true;
  const text = String(message || "").toLowerCase();
  return [
    "quota",
    "rate limit",
    "rate_limit",
    "resource exhausted",
    "resource_exhausted",
    "api key",
    "api_key",
    "permission_denied",
    "permission denied",
    "service_disabled",
    "service disabled",
    "billing",
  ].some((needle) => text.includes(needle));
}

export function missingKeysMessage() {
  return "Netlify 尚未设置 GEMINI_API_KEY 或 GEMINI_API_KEY_2";
}
