// Minimal client for the Gemini Interactions API (raw HTTP, no SDK, runs in Deno and Node).
// Paid tier only: the Unpaid Services terms forbid sending personal information such as resumes.
// store:false keeps Google from retaining the request (default retention on the paid tier is 55 days).
export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const API_REVISION = "2026-05-20";
const BLOCK_CODES = new Set(["safety", "jailbreak", "prohibited_content", "blocklist"]);

export class GeminiError extends Error {
  /** kind: "blocked" | "auth" | "rate" | "unavailable" | "bad_request" | "incomplete" | "empty" */
  constructor(kind, message, status) { super(message); this.kind = kind; this.status = status; }
}

/** Text of the model's answer: last model_output step that carries text. */
export function outputText(res) {
  if (typeof res.output_text === "string") return res.output_text;
  const steps = Array.isArray(res.steps) ? res.steps : [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.type && s.type !== "model_output") continue;
    const text = (s.content || []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("");
    if (text) return text;
  }
  return "";
}

/**
 * One structured call. parts: [{type:"text",text} | {type:"document",data,mime_type}].
 * Retries once on 408/429/5xx (Google's guidance: back off, never retry 400/403).
 */
export async function generateJson({ apiKey, model, system, parts, schema, thinking = "minimal", maxTokens = 16000, fetchImpl = fetch }) {
  const body = JSON.stringify({
    model,
    system_instruction: system,
    input: parts,
    response_format: { type: "text", mime_type: "application/json", schema },
    generation_config: { max_output_tokens: maxTokens, thinking_level: thinking },
    store: false
  });
  let r;
  for (let attempt = 0; attempt < 2; attempt++) {
    r = await fetchImpl(GEMINI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey, "Api-Revision": API_REVISION },
      body
    });
    if (![408, 429, 500, 502, 503, 504].includes(r.status) || attempt === 1) break;
    await new Promise((ok) => setTimeout(ok, 1500 + Math.random() * 1500));
  }
  const out = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = String(out?.error?.code ?? out?.error?.status ?? "");
    const msg = String(out?.error?.message ?? `HTTP ${r.status}`);
    if (r.status === 400 && (BLOCK_CODES.has(code) || /^Input blocked/i.test(msg))) throw new GeminiError("blocked", msg, r.status);
    if (r.status === 401 || r.status === 403) throw new GeminiError("auth", msg, r.status);
    if (r.status === 429) throw new GeminiError("rate", msg, r.status);
    if (r.status >= 500 || r.status === 408) throw new GeminiError("unavailable", msg, r.status);
    throw new GeminiError("bad_request", msg, r.status);
  }
  if (out.status === "incomplete") throw new GeminiError("incomplete", "output cut off by max_output_tokens", 200);
  if (out.status === "failed") throw new GeminiError("blocked", "interaction failed", 200);
  const text = outputText(out);
  if (!text) throw new GeminiError("empty", "no text in response", 200);
  return { data: JSON.parse(text), usage: out.usage };
}
