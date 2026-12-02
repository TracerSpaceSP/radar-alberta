// Radar Alberta API: runs the two resume agents on Claude Sonnet 5.5, on demand.
// POST /profile  {file: base64, media_type: "application/pdf" | "text/plain"}          -> anonymized profile
// POST /match    {profile, preferences, job_ids: [..25]}                                -> {evaluations}
// The model only scores fit; the site ranks in code, so a manipulated resume cannot reorder jobs.
import Anthropic from "@anthropic-ai/sdk";
import { MATCH_SCHEMA, MATCH_SYSTEM, PROFILE_SCHEMA, PROFILE_SYSTEM } from "./prompts.js";

const MODEL = "claude-sonnet-5-5";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_JOBS = 25;
const STATUSES = ["open_permit", "needs_lmia", "aaip_target", "citizen_pr"];
const SCORE_KEYS = ["skills", "experience", "seniority", "credentials", "language", "preferences"];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function cors(env, origin) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = origin && allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0] || "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });

// One structured call. Server-side fallback reroutes the categories Sonnet 5.5 can decline (cyber, frontier_llm).
async function callClaude(env, system, content, schema, effort) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, fetch: env.FETCH });
  let res;
  try {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort, format: { type: "json_schema", schema } },
      system,
      messages: [{ role: "user", content }]
    });
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) throw new HttpError(429, "O serviço de análise está ocupado. Tente de novo em um minuto.");
    if (err instanceof Anthropic.AuthenticationError) throw new HttpError(500, "A chave da API do Claude não está configurada no servidor.");
    if (err instanceof Anthropic.BadRequestError) throw new HttpError(422, "O arquivo não pôde ser lido. Envie um PDF com texto selecionável.");
    if (err instanceof Anthropic.APIError) throw new HttpError(502, "O serviço de análise falhou. Tente de novo.");
    throw err;
  }
  if (res.stop_reason === "refusal") throw new HttpError(422, "A análise foi recusada para este arquivo.");
  if (res.stop_reason === "max_tokens") throw new HttpError(502, "A resposta ficou incompleta. Tente de novo.");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

async function profile(env, body) {
  const { file, media_type: mediaType } = body;
  if (typeof file !== "string" || !file) throw new HttpError(400, "Envie o currículo.");
  if (file.length * 0.75 > MAX_FILE_BYTES) throw new HttpError(413, "O arquivo passa de 5 MB.");
  let doc;
  if (mediaType === "application/pdf") doc = { type: "document", source: { type: "base64", media_type: "application/pdf", data: file.replace(/\s/g, "") } };
  else if (mediaType === "text/plain") doc = { type: "document", source: { type: "text", media_type: "text/plain", data: new TextDecoder().decode(Uint8Array.from(atob(file), (c) => c.charCodeAt(0))) } };
  else throw new HttpError(415, "Envie um PDF ou TXT.");
  const today = new Date().toISOString().slice(0, 10);
  return callClaude(env, PROFILE_SYSTEM, [doc, { type: "text", text: `Current date: ${today}\nParse the attached resume.` }], PROFILE_SCHEMA, "medium");
}

// Jobs come from the published site data, never from the client, so the endpoint cannot be used as a free-form LLM proxy.
let jobsCache = null;
async function loadJobs(env) {
  if (jobsCache && Date.now() - jobsCache.at < 3600e3) return jobsCache.map;
  const base = env.SITE_URL.replace(/\/$/, "");
  const [jobs, details] = await Promise.all(["jobs.json", "details.json"].map((f) => fetch(`${base}/data/${f}`, { cf: { cacheTtl: 3600 } }).then((r) => {
    if (!r.ok) throw new HttpError(502, "Não foi possível carregar as vagas.");
    return r.json();
  })));
  const map = new Map(jobs.map((j) => [j.id, { ...j, det: details[j.id] || {} }]));
  jobsCache = { at: Date.now(), map };
  return map;
}

function validPrefs(p) {
  if (!p || !STATUSES.includes(p.work_status)) throw new HttpError(400, "Situação de trabalho inválida.");
  return {
    work_status: p.work_status,
    preferred_cities: Array.isArray(p.preferred_cities) ? p.preferred_cities.slice(0, 8).map(String) : [],
    accepts_remote: Boolean(p.accepts_remote),
    min_salary_cad_year: Number.isFinite(p.min_salary_cad_year) ? p.min_salary_cad_year : null
  };
}

function checkEvaluations(out, ids) {
  const seen = new Set();
  for (const e of out.evaluations || []) {
    if (!ids.has(e.job_id) || seen.has(e.job_id)) return false;
    if (!SCORE_KEYS.every((k) => Number.isInteger(e.scores?.[k]) && e.scores[k] >= 0 && e.scores[k] <= 100)) return false;
    seen.add(e.job_id);
  }
  return seen.size === ids.size;
}

async function match(env, body) {
  const ids = [...new Set(Array.isArray(body.job_ids) ? body.job_ids.map(String) : [])].slice(0, MAX_JOBS);
  if (!ids.length) throw new HttpError(400, "Nenhuma vaga para avaliar.");
  if (!body.profile || typeof body.profile !== "object") throw new HttpError(400, "Perfil ausente.");
  const prefs = validPrefs(body.preferences);
  const all = await loadJobs(env);
  const jobs = ids.map((id) => all.get(id)).filter(Boolean).map((j) => ({
    job_id: j.id, title: j.t, company: j.e, city: j.c,
    salary_min: j.w?.[0] ?? null, salary_max: j.w?.[1] ?? null, salary_unit: j.w?.[2] ?? null,
    noc21: j.det.n || null, requirements: j.det.r || "(posting details not collected)", lmia_status: j.lm
  }));
  if (!jobs.length) throw new HttpError(400, "As vagas pedidas não existem.");
  const valid = new Set(jobs.map((j) => j.job_id));
  const text = `<candidate_profile>\n${JSON.stringify(body.profile)}\n</candidate_profile>\n\n<candidate_preferences>\n${JSON.stringify(prefs)}\n</candidate_preferences>\n\n<jobs>\n${JSON.stringify(jobs)}\n</jobs>`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await callClaude(env, MATCH_SYSTEM, [{ type: "text", text }], MATCH_SCHEMA, "medium");
    if (checkEvaluations(out, valid)) return out;
  }
  throw new HttpError(502, "A avaliação voltou incompleta. Tente de novo.");
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const headers = cors(env, origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    const { pathname } = new URL(request.url);
    if (request.method !== "POST" || !["/profile", "/match"].includes(pathname)) return json({ error: "Não encontrado." }, 404, headers);
    try {
      if (env.LIMITER) {
        const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") || "anon" });
        if (!success) throw new HttpError(429, "Muitas análises seguidas. Espere um minuto.");
      }
      const body = await request.json().catch(() => { throw new HttpError(400, "Corpo da requisição inválido."); });
      const out = pathname === "/profile" ? await profile(env, body) : await match(env, body);
      return json(out, 200, headers);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500 && !(err instanceof HttpError)) console.error(err);
      return json({ error: err instanceof HttpError ? err.message : "Erro inesperado." }, status, headers);
    }
  }
};
