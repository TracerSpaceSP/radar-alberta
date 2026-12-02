// Offline smoke test: fakes the Gemini API and the database, checks request shape, validation, limits and errors.
import { handle } from "../core.js";

const sent = [];
let reply, replyStatus = 200, replyBody = null;
const modelFetch = async (url, init) => {
  sent.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
  const body = replyBody ?? { id: "v1_x", object: "interaction", status: "completed", steps: [
    { type: "thought", content: [] },
    { type: "model_output", content: [{ type: "text", text: JSON.stringify(reply) }] }
  ], usage: { total_input_tokens: 1, total_output_tokens: 1 } };
  return new Response(JSON.stringify(body), { status: replyStatus, headers: { "content-type": "application/json" } });
};
const DB = {
  1: { id: "1", title: "cook", employer: "A", city: "Calgary", wage_min: 20, wage_max: 20, wage_unit: "hour", noc: "63200", requirements: "Tasks: cook", lmia_status: "requested" },
  2: { id: "2", title: "chef", employer: "B", city: "Banff", wage_min: null, wage_max: null, wage_unit: null, noc: null, requirements: null, lmia_status: "requested" }
};
let blocked = null;
const deps = {
  apiKey: "test", modelFetch, allowedOrigins: "https://x.test",
  loadJobs: async (ids) => ids.map((id) => DB[id]).filter(Boolean),
  limit: async () => blocked
};
const BASE = "https://p.supabase.co/functions/v1/agents";
const post = (path, body, d = deps) => handle(new Request(BASE + path, { method: "POST", headers: { Origin: "https://x.test", "Content-Type": "application/json" }, body: JSON.stringify(body) }), d);
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exit(1); } console.log("ok", m); };

const PROFILE = { schema_version: "1", headline: "x", total_years_experience: 1, seniority: "mid", roles: [], skills: [], education: [], certifications: [], languages: [], noc21_candidates: [], regulated_profession_flags: [], data_quality: { is_resume: true, warnings: [] } };
reply = PROFILE;
let r = await post("/profile", { file: btoa("%PDF-1.4 fake"), media_type: "application/pdf" });
assert(r.status === 200, "profile 200");
const b = sent[0].body;
assert(sent[0].url.endsWith("/v1beta/interactions") && sent[0].headers["x-goog-api-key"] === "test", "interactions endpoint, key header");
assert(b.model === "gemini-4-hydrogen" && b.store === false && b.response_format.mime_type === "application/json" && b.response_format.schema.type === "object", "model, store:false, json schema");
assert(b.input[0].type === "document" && b.input[0].mime_type === "application/pdf" && typeof b.input[0].data === "string", "pdf document part");
assert(typeof b.system_instruction === "string" && b.generation_config.thinking_level === "low", "system instruction, thinking level");
assert(r.headers.get("Access-Control-Allow-Origin") === "https://x.test", "cors origin");

r = await post("/profile", { file: btoa("Cook, 5 years"), media_type: "text/plain" }, { ...deps, model: "gemini-x", thinking: { profile: "high" } });
assert(r.status === 200 && sent.at(-1).body.input[0].text.includes("<resume>") && sent.at(-1).body.model === "gemini-x" && sent.at(-1).body.generation_config.thinking_level === "high", "txt as tagged text, model and thinking override");

const ev = (id) => ({ job_id: id, scores: { skills: 1, experience: 2, seniority: 3, credentials: 4, language: 5, preferences: 6 }, reasons: ["a"], gaps: [], red_flags: [] });
reply = { evaluations: [ev("1"), ev("2")] };
r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "needs_lmia", preferred_cities: ["Calgary"], min_salary_cad_year: 40000 }, job_ids: ["1", "2", "999"] });
assert(r.status === 200, "match 200");
const jobsSent = JSON.parse(sent.at(-1).body.input[0].text.match(/<jobs>\n(.*)\n<\/jobs>/s)[1]);
assert(jobsSent.length === 2 && jobsSent[0].noc21 === "63200" && sent.at(-1).body.generation_config.thinking_level === "medium", "jobs come from the database, unknown id dropped");

reply = { evaluations: [ev("1")] };
let before = sent.length;
r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "needs_lmia" }, job_ids: ["1", "2"] });
assert(r.status === 502 && sent.length - before === 2, "incomplete evaluation retried once then 502");

reply = PROFILE;
replyStatus = 429; replyBody = { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota" } };
before = sent.length;
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 429 && sent.length - before === 2, "429 retried once, then 429 to the visitor");
replyStatus = 400; replyBody = { error: { code: "safety", message: "Request blocked due to safety violations" } };
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 422, "safety block -> 422");
replyStatus = 403; replyBody = { error: { code: 403, status: "PERMISSION_DENIED", message: "denied" } };
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 503 && (await r.json()).error.includes("faturamento"), "403 -> 503 key/billing message");
replyStatus = 200; replyBody = { status: "incomplete", steps: [{ type: "model_output", content: [{ type: "text", text: "{\"a\":" }] }] };
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 502, "incomplete output -> 502");
replyBody = { status: "completed", steps: [{ type: "model_output", content: [{ type: "text", text: "{\"headline\":\"x\"}" }] }] };
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 502, "profile missing fields -> 502");
replyBody = null;

r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "x" }, job_ids: ["1"] });
assert(r.status === 400, "bad status rejected");
r = await post("/profile", { file: btoa("x"), media_type: "image/png" });
assert(r.status === 415, "unsupported type rejected");
r = await handle(new Request(BASE + "/other", { method: "GET" }), deps);
assert(r.status === 404, "unknown route 404");

blocked = "Muitas análises seguidas. Espere um minuto.";
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" });
assert(r.status === 429, "rate limit 429");
blocked = null;

r = await handle(new Request(BASE + "/status"), deps);
assert(r.status === 200 && (await r.json()).live === true, "status live with key");
r = await handle(new Request(BASE + "/status"), { ...deps, apiKey: "" });
assert((await r.json()).live === false, "status off without key");

before = sent.length;
r = await post("/profile", { file: btoa("x"), media_type: "text/plain" }, { ...deps, apiKey: undefined });
assert(r.status === 503 && (await r.json()).error.includes("ativada") && sent.length === before, "no API key -> 503, no model call");
