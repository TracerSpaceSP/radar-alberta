// JSON over HTTP with retry: up to 3 attempts, exponential backoff (1 s, 2 s) on network errors, timeouts,
// 408, 429 and 5xx. Other 4xx fail at once: retrying a bad key or a bad request only burns the quota.
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const retryable = (status) => status === 408 || status === 429 || status >= 500;
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function createHttp({ fetchImpl = fetch, tries = 3, baseMs = 1000, timeoutMs = 20000, wait = sleep } = {}) {
  let calls = 0;
  async function getJson(url, init = {}) {
    for (let attempt = 1; ; attempt++) {
      calls++;
      let error;
      try {
        const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        if (res.ok) return await res.json();
        error = new HttpError(res.status, `HTTP ${res.status}`);
        if (!retryable(res.status)) throw error;
      } catch (e) {
        if (e instanceof HttpError && !retryable(e.status)) throw e;
        error = e instanceof HttpError ? e : new HttpError(0, String(e?.message ?? e));
      }
      if (attempt >= tries) throw error;
      await wait(baseMs * 2 ** (attempt - 1));
    }
  }
  return { getJson, calls: () => calls };
}

/** Error text safe to store and log: secrets (API keys in query strings or paths) replaced by ***. */
export function redact(message, secrets = []) {
  let out = String(message ?? "");
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("***");
  return out.replace(/(app_key|app_id|api_key|key)=[^&\s)"']+/gi, "$1=***").slice(0, 300);
}
