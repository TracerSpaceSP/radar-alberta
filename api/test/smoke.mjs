// Offline smoke test: fakes the Anthropic API and the site data, checks request shape, validation and errors.
import worker from "../src/index.js";
const sent = [];
let reply;
const anthropicFetch = async (url, init) => {
  sent.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
  return new Response(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply) }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
};
globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).endsWith("jobs.json")
  ? [{ id: "1", t: "cook", e: "A", c: "Calgary", w: [20, 20, "hour", 20, 20], lm: "requested" }, { id: "2", t: "chef", e: "B", c: "Banff", w: null, lm: "requested" }]
  : { 1: { n: "63200", r: "Tasks: cook" } }), { headers: { "content-type": "application/json" } });
const env = { ANTHROPIC_API_KEY: "test", FETCH: anthropicFetch, SITE_URL: "https://x.test/site", ALLOWED_ORIGINS: "https://x.test" };
const post = (path, body) => worker.fetch(new Request("https://api.test" + path, { method: "POST", headers: { Origin: "https://x.test", "Content-Type": "application/json" }, body: JSON.stringify(body) }), env);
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
assert(jobsSent.length === 2 && jobsSent[0].noc21 === "63200" && !("eligibility_score" in jobsSent[0]), "jobs come from site data, unknown id dropped");

reply = { evaluations: [ev("1")] };
const before = sent.length;
r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "needs_lmia" }, job_ids: ["1", "2"] });
assert(r.status === 502 && sent.length - before === 2, "incomplete evaluation retried once then 502");

r = await post("/match", { profile: { a: 1 }, preferences: { work_status: "x" }, job_ids: ["1"] });
assert(r.status === 400, "bad status rejected");
r = await post("/profile", { file: btoa("x"), media_type: "image/png" });
assert(r.status === 415, "unsupported type rejected");
r = await worker.fetch(new Request("https://api.test/other", { method: "GET" }), env);
assert(r.status === 404, "unknown route 404");
