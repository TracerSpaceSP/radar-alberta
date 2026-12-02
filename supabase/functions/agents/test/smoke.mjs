// Offline smoke test: fakes the Anthropic API and the database, checks request shape, validation, limits and errors.
import { handle } from "../core.js";

const sent = [];
let reply;
const anthropicFetch = async (url, init) => {
  sent.push({ url: String(url), body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
};
const DB = {
  1: { id: "1", title: "cook", employer: "A", city: "Calgary", wage_min: 20, wage_max: 20, wage_unit: "hour", noc: "63200", requirements: "Tasks: cook", lmia_status: "requested" },
  2: { id: "2", title: "chef", employer: "B", city: "Banff", wage_min: null, wage_max: null, wage_unit: null, noc: null, requirements: null, lmia_status: "requested" }
};
let blocked = null;
const deps = {
  apiKey: "test", anthropicFetch, allowedOrigins: "https://x.test",
  loadJobs: async (ids) => ids.map((id) => DB[id]).filter(Boolean),
  limit: async () => blocked
};
const BASE = "https://p.supabase.co/functions/v1/agents";
const post = (path, body, d = deps) => handle(new Request(BASE + path, { method: "POST", headers: { Origin: "https://x.test", "Content-Type": "application/json" }, body: JSON.stringify(body) }), d);
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exit(1); } console.log("ok", m); };

reply = { schema_version: "1", headline: "x", total_years_experience: 1, seniority: "mid", roles: [], skills: [], education: [], certifications: [], languages: [], noc21_candidates: [], regulated_profession_flags: [], data_quality: { is_resume: true, warnings: [] } };
let r = await post("/profile", { file: btoa("%PDF-1.4 fake"), media_type: "application/pdf" });
assert(r.status === 200, "profile 200");
const b = sent[0].body;
assert(b.model === "claude-sonnet-5-5" && b.fallbacks === "default" && b.output_config.format.type === "json_schema", "model, fallback, schema");
assert(b.messages[0].content[0].type === "document" && b.messages[0].content[0].source.media_type === "application/pdf", "pdf document block");
assert(r.headers.get("Access-Control-Allow-Origin") === "https://x.test", "cors origin");

const ev = (id) => ({ job_id: id, scores: { skills: 1, experience: 2, seniority: 3, credentials: 4, language: 5, preferences: 6 }, reasons: ["a"], gaps: [], red_flags: [] });
reply = { evaluations: [ev("1"), ev("2")] };
r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "needs_lmia", preferred_cities: ["Calgary"], min_salary_cad_year: 40000 }, job_ids: ["1", "2", "999"] });
assert(r.status === 200, "match 200");
const jobsSent = JSON.parse(sent.at(-1).body.messages[0].content[0].text.match(/<jobs>\n(.*)\n<\/jobs>/s)[1]);
assert(jobsSent.length === 2 && jobsSent[0].noc21 === "63200" && !("eligibility_score" in jobsSent[0]), "jobs come from the database, unknown id dropped");

reply = { evaluations: [ev("1")] };
const before = sent.length;
r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "needs_lmia" }, job_ids: ["1", "2"] });
assert(r.status === 502 && sent.length - before === 2, "incomplete evaluation retried once then 502");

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

r = await post("/profile", { file: btoa("x"), media_type: "text/plain" }, { ...deps, apiKey: undefined });
assert(r.status === 503 && (await r.json()).error.includes("ativada"), "no API key -> 503, no Claude call");
