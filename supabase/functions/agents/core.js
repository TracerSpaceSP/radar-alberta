// Radar Alberta resume agents on Claude Sonnet 5.5, run on demand. Runtime-neutral: index.ts wires it to
// Supabase (Deno, Postgres); test/smoke.mjs wires it to fakes under Node.
// POST .../profile  {file: base64, media_type: "application/pdf" | "text/plain"}  -> anonymized profile
// POST .../match    {profile, preferences, job_ids: [..25]}                        -> {evaluations}
// GET  .../status                                                                  -> {live: is the Claude key set}
// The model only scores fit; the site ranks in code, so a manipulated resume cannot reorder jobs.
import Anthropic from "@anthropic-ai/sdk";
import { MATCH_SCHEMA, MATCH_SYSTEM, PROFILE_SCHEMA, PROFILE_SYSTEM } from "./prompts.js";

const MODEL = "claude-sonnet-5-5";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_JOBS = 25;
const STATUSES = ["open_permit", "needs_lmia", "aaip_target", "citizen_pr"];
const SCORE_KEYS = ["skills", "experience", "seniority", "credentials", "language", "preferences"];

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function cors(allowedOrigins, origin) {
  const allowed = (allowedOrigins || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = origin && allowed.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : allowed[0] || "null",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });

// One structured call. Server-side fallback reroutes the categories Sonnet 5.5 can decline (cyber, frontier_llm).
async function callClaude(deps, system, content, schema, effort) {
  if (!deps.apiKey) throw new HttpError(503, "A análise ao vivo ainda não foi ativada neste servidor. Veja os exemplos.");
  const client = new Anthropic({ apiKey: deps.apiKey, fetch: deps.anthropicFetch });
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
    if (err instanceof Anthropic.AuthenticationError) throw new HttpError(503, "A chave da API do Claude no servidor é inválida.");
    if (err instanceof Anthropic.BadRequestError) throw new HttpError(422, "O arquivo não pôde ser lido. Envie um PDF com texto selecionável.");
    if (err instanceof Anthropic.APIError) throw new HttpError(502, "O serviço de análise falhou. Tente de novo.");
    throw err;
  }
  if (res.stop_reason === "refusal") throw new HttpError(422, "A análise foi recusada para este arquivo.");
  if (res.stop_reason === "max_tokens") throw new HttpError(502, "A resposta ficou incompleta. Tente de novo.");
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

async function profile(deps, body) {
  const { file, media_type: mediaType } = body;
  if (typeof file !== "string" || !file) throw new HttpError(400, "Envie o currículo.");
  if (file.length * 0.75 > MAX_FILE_BYTES) throw new HttpError(413, "O arquivo passa de 5 MB.");
  let doc;
  if (mediaType === "application/pdf") doc = { type: "document", source: { type: "base64", media_type: "application/pdf", data: file.replace(/\s/g, "") } };
  else if (mediaType === "text/plain") doc = { type: "document", source: { type: "text", media_type: "text/plain", data: new TextDecoder().decode(Uint8Array.from(atob(file), (c) => c.charCodeAt(0))) } };
  else throw new HttpError(415, "Envie um PDF ou TXT.");
  const today = new Date().toISOString().slice(0, 10);
  return callClaude(deps, PROFILE_SYSTEM, [doc, { type: "text", text: `Current date: ${today}\nParse the attached resume.` }], PROFILE_SCHEMA, "medium");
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

// Jobs come from the database (deps.loadJobs), never from the client, so the endpoint is not a free-form LLM proxy.
async function match(deps, body) {
  const ids = [...new Set(Array.isArray(body.job_ids) ? body.job_ids.map(String) : [])].slice(0, MAX_JOBS);
  if (!ids.length) throw new HttpError(400, "Nenhuma vaga para avaliar.");
  if (!body.profile || typeof body.profile !== "object") throw new HttpError(400, "Perfil ausente.");
  const prefs = validPrefs(body.preferences);
  const jobs = (await deps.loadJobs(ids)).map((j) => ({
    job_id: j.id, title: j.title, company: j.employer, city: j.city,
    salary_min: j.wage_min ?? null, salary_max: j.wage_max ?? null, salary_unit: j.wage_unit ?? null,
    noc21: j.noc || null, requirements: j.requirements || "(posting details not collected)", lmia_status: j.lmia_status
  }));
  if (!jobs.length) throw new HttpError(400, "As vagas pedidas não existem.");
  const valid = new Set(jobs.map((j) => j.job_id));
  const text = `<candidate_profile>\n${JSON.stringify(body.profile)}\n</candidate_profile>\n\n<candidate_preferences>\n${JSON.stringify(prefs)}\n</candidate_preferences>\n\n<jobs>\n${JSON.stringify(jobs)}\n</jobs>`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const out = await callClaude(deps, MATCH_SYSTEM, [{ type: "text", text }], MATCH_SCHEMA, "medium");
    if (checkEvaluations(out, valid)) return out;
  }
  throw new HttpError(502, "A avaliação voltou incompleta. Tente de novo.");
}

/**
 * deps: { apiKey, allowedOrigins, loadJobs(ids) -> rows, limit(request) -> error message | null, anthropicFetch? }
 */
export async function handle(request, deps) {
  const headers = cors(deps.allowedOrigins, request.headers.get("Origin"));
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  const route = new URL(request.url).pathname.split("/").filter(Boolean).pop();
  // Lets the site enable the upload only when the server can actually call Claude. No model call, no DB.
  if (request.method === "GET" && route === "status") return json({ live: Boolean(deps.apiKey) }, 200, { ...headers, "Cache-Control": "public, max-age=300" });
  if (request.method !== "POST" || !["profile", "match"].includes(route)) return json({ error: "Não encontrado." }, 404, headers);
  try {
    const blocked = deps.limit ? await deps.limit(request) : null;
    if (blocked) throw new HttpError(429, blocked);
    const body = await request.json().catch(() => { throw new HttpError(400, "Corpo da requisição inválido."); });
    const out = route === "profile" ? await profile(deps, body) : await match(deps, body);
    return json(out, 200, headers);
  } catch (err) {
    if (!(err instanceof HttpError)) console.error(err);
    return json({ error: err instanceof HttpError ? err.message : "Erro inesperado." }, err instanceof HttpError ? err.status : 500, headers);
  }
}
