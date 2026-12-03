// Offline tests: every HTTP call is faked, the database is an in-memory fake. Run: npm test (Node 22+).
import { readFileSync } from "node:fs";
import { runAggregation } from "../core.js";
import { createClassifier } from "../lib/classify.js";
import { createHttp, redact } from "../lib/http.js";
import { cityOf, cleanText, contractOf, isAlberta, isoDate, salaryOf, summary } from "../lib/normalize.js";
import { dedupBatch, mergeWithStored } from "../lib/dedup.js";
import { adzuna, mapAdzuna } from "../adapters/adzuna.js";
import { jooble, mapJooble } from "../adapters/jooble.js";
import { empresas, mapAshby, mapGreenhouse, mapLever } from "../adapters/empresas.js";
import { buildSources } from "../sources.js";

const here = (p) => new URL(p, import.meta.url);
const json = (p) => JSON.parse(readFileSync(here(p), "utf-8"));
const mapa = json("../config/mapa-categorias.json"), palavras = json("../config/palavras-chave.json");
const assert = (c, m) => { if (!c) { console.error("FAIL", m); process.exit(1); } console.log("ok", m); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const NOW = new Date("2026-12-03T12:00:00Z");
const noWait = async () => {};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/* ---------- normalize ---------- */
assert(cleanText("&lt;p&gt;Build &amp;amp; ship&lt;/p&gt;&lt;ul&gt;&lt;li&gt;APIs&lt;/li&gt;&lt;/ul&gt;") === "Build & ship APIs", "double-escaped HTML (Greenhouse) becomes plain text");
assert(cleanText("<strong>Cook</strong>&nbsp;needed <script>x()</script>") === "Cook needed", "tags, scripts and entities removed");
const long = summary("word ".repeat(120));
assert(long.length <= 251 && long.endsWith("…") && !long.includes("  "), "summary cut near 250 chars at a word boundary");
assert(isAlberta("Calgary, AB") && isAlberta("Edmonton, Alberta, Canada") && isAlberta("Red Deer") && !isAlberta("Toronto, ON") && !isAlberta("Remote - Canada") && !isAlberta("Vancouver, British Columbia"), "Alberta detection");
assert(cityOf("Calgary, AB") === "Calgary" && cityOf("Alberta") === "" && cityOf("Red Deer") === "Red Deer", "city from location text");
assert(contractOf("permanent", "full_time") === "integral" && contractOf("Part-time") === "parcial" && contractOf("contract", "full_time") === "temporario" && contractOf(null) === null, "contract type mapping");
assert(eq(salaryOf("CA$70K – CA$110K • Offers Equity"), { min: 70000, max: 110000, unidade: "ano" }) && eq(salaryOf("$25 per hour"), { min: 25, max: 25, unidade: "hora" }) && eq(salaryOf("CA$45,760"), { min: 45760, max: 45760, unidade: "ano" }) && salaryOf("Competitive") === null, "salary text parsing");
assert(isoDate("2027-01-01", NOW) === NOW.toISOString() && isoDate("bad") === null, "future dates clamped, bad dates dropped");

/* ---------- classifier ---------- */
const classify = createClassifier({ mapa, palavras });
const c = (titulo, extra = {}) => classify({ titulo, resumo: "", fonte: "x", ...extra });
assert(classify({ titulo: "Anything", fonte: "adzuna", categoria_fonte: "it-jobs" }) === "Tecnologia", "Adzuna category tag mapped first");
assert(classify({ titulo: "Line Cook", fonte: "adzuna", categoria_fonte: "part-time-jobs" }) === "Hotelaria e Alimentação", "unmapped category falls back to keywords");
const cases = { "Staff Software Engineer": "Tecnologia", "Mechanical Engineer": "Engenharia", "Solutions Architect": "Tecnologia", "Architect": "Engenharia",
  "Registered Nurse": "Saúde", "Heavy Duty Mechanic": "Construção e Ofícios", "Truck Driver Class 1": "Logística e Transporte",
  "Food Service Supervisor": "Hotelaria e Alimentação", "Oil and Gas Engineer": "Petróleo Gás e Energia", "Payroll Administrator": "Administrativo e Finanças",
  "Sales Representative - Masonville Place": "Vendas e Atendimento", "Early Childhood Educator": "Educação", "Farm Worker": "Agricultura", "Zzyzx": "Outros" };
for (const [t, area] of Object.entries(cases)) assert(c(t) === area, `"${t}" -> ${area} (got ${c(t)})`);
let bad = false; try { createClassifier({ mapa: { adzuna: { x: "Nope" } } }); } catch { bad = true; }
assert(bad, "unknown area in config is rejected at startup");
const jb = json("../../../../data/jobs.json");
const outrosJb = jb.filter((j) => c(j.t) === "Outros");
console.log(`  Job Bank real titles: ${jb.length}, Outros ${outrosJb.length} (${(100 * outrosJb.length / jb.length).toFixed(1)}%), e.g. ${[...new Set(outrosJb.map((j) => j.t))].slice(0, 8).join("; ")}`);
assert(outrosJb.length / jb.length < 0.10, "under 10% of the 1,166 real Job Bank titles fall into Outros (personal services have no area)");

/* ---------- http retry ---------- */
let calls = 0, waits = [];
let http = createHttp({ fetchImpl: async () => (++calls < 3 ? reply({}, 503) : reply({ ok: 1 })), wait: async (ms) => waits.push(ms) });
assert(eq(await http.getJson("https://x"), { ok: 1 }) && calls === 3 && eq(waits, [1000, 2000]) && http.calls() === 3, "503 twice then 200: 3 attempts, backoff 1 s, 2 s");
calls = 0; http = createHttp({ fetchImpl: async () => { calls++; return reply({}, 401); }, wait: noWait });
let err = null; try { await http.getJson("https://x"); } catch (e) { err = e; }
assert(err?.status === 401 && calls === 1, "401 is not retried");
calls = 0; http = createHttp({ fetchImpl: async () => { calls++; throw new TypeError("error sending request for url (https://api.adzuna.com/v1?app_id=abc123&app_key=SECRETKEY99)"); }, wait: noWait });
err = null; try { await http.getJson("https://x"); } catch (e) { err = e; }
assert(calls === 3 && err.status === 0, "network error retried 3 times then thrown");
const red = redact(err.message, ["SECRETKEY99"]);
assert(!red.includes("SECRETKEY99") && !red.includes("abc123") && red.includes("app_key=***"), "secrets redacted from stored errors");

/* ---------- adapters ---------- */
const AZ = (id, over = {}) => ({ id, title: "<strong>Line Cook</strong>", description: "Cook &amp; prep <b>daily</b>", created: "2026-12-02T10:00:00Z",
  redirect_url: `https://www.adzuna.ca/land/ad/${id}?se=x&utm_medium=api`, company: { display_name: "Cafe Uno Ltd" },
  location: { display_name: "Calgary, Alberta", area: ["Canada", "Alberta", "Calgary"] }, category: { tag: "hospitality-catering-jobs" },
  salary_min: 38000, salary_max: 42000, salary_is_predicted: "0", contract_time: "full_time", ...over });
const a1 = mapAdzuna(AZ("1"), NOW);
assert(a1.titulo === "Line Cook" && a1.empresa === "Cafe Uno Ltd" && a1.cidade === "Calgary" && a1.resumo === "Cook & prep daily" && a1.link === "https://www.adzuna.ca/land/ad/1?se=x&utm_medium=api" && a1.salario_unidade === "ano" && a1.tipo_contrato === "integral" && a1.categoria_fonte === "hospitality-catering-jobs", "Adzuna mapping, redirect_url unmodified");
assert(mapAdzuna(AZ("2", { salary_is_predicted: "1" }), NOW).salario_min === null, "Adzuna predicted salary dropped");
assert(mapAdzuna(AZ("3", { location: { area: ["Canada", "British Columbia", "Vancouver"] } }), NOW) === null, "Adzuna result outside Alberta dropped");
const seen = [];
const azFetch = async (url) => { seen.push(String(url)); const page = Number(String(url).match(/search\/(\d+)\?/)[1]);
  return reply({ results: page === 1 ? Array.from({ length: 50 }, (_, i) => AZ(`p1-${i}`)) : [AZ("p2-0")] }); };
const az = adzuna({ appId: "ID1", appKey: "KEY1" });
const azOut = await az.fetchJobs({ http: createHttp({ fetchImpl: azFetch, wait: noWait }), since: new Date("2026-12-02T12:00:00Z"), wait: noWait, now: NOW });
const q = new URL(seen[0]).searchParams;
assert(azOut.length === 51 && seen.length === 2 && q.get("where") === "Alberta" && q.get("max_days_old") === "4" && q.get("results_per_page") === "50" && q.get("sort_by") === "date" && seen[0].includes("/jobs/ca/search/1?"), "Adzuna: Canada endpoint, Alberta, days since last run + 3, stops on a short page");
seen.length = 0;
await az.fetchJobs({ http: createHttp({ fetchImpl: azFetch, wait: noWait }), since: null, maxCalls: 1, wait: noWait, now: NOW });
assert(seen.length === 1 && new URL(seen[0]).searchParams.get("max_days_old") === "30", "Adzuna: monthly budget caps the pages, first run looks back 30 days");

const jo = mapJooble({ id: 77, title: "Welder", location: "Edmonton, AB", snippet: "&nbsp;Weld <b>pipes</b>", salary: "$32 - $38 per hour", type: "Full-time", link: "https://jooble.org/desc/77", company: "Steel Co", updated: "2026-12-01T00:00:00.0000000" }, NOW);
assert(jo.cidade === "Edmonton" && jo.resumo === "Weld pipes" && jo.salario_min === 32 && jo.salario_max === 38 && jo.salario_unidade === "hora" && jo.tipo_contrato === "integral" && jo.id === "jooble:77" && jo.publicada_em === "2026-12-01T00:00:00.000Z", "Jooble mapping, zone-less timestamp read as UTC");
assert(mapJooble({ id: 1, title: "x", location: "Regina, SK", link: "https://j", updated: "2026-12-01" }, NOW) === null, "Jooble outside Alberta dropped");
assert(mapJooble({ id: 2, title: "x", location: "Calgary, AB", link: "https://j", salary: "17,600 UAH", updated: "2026-12-01" }, NOW).salario_min === null, "Jooble salary in another currency dropped");
const JO = (id, updated) => ({ id, title: "Welder", location: "Calgary, AB", link: `https://ca.jooble.org/jdp/${id}`, company: "Steel Co", updated });
const joSent = [];
const joOut = await jooble({ apiKey: "JKEY", perPage: 2 }).fetchJobs({ http: createHttp({ fetchImpl: async (url, init) => { const b = JSON.parse(init.body); joSent.push({ url, ...b, method: init.method });
  return reply({ totalCount: 3, jobs: b.page === 1 ? [JO(1, "2026-12-02T10:00:00.0000000"), JO(2, "2026-10-01T10:00:00.0000000")] : [JO(3, "2026-12-01T10:00:00.0000000")] }); }, wait: noWait }), since: null, wait: noWait, now: NOW });
assert(joSent[0].url === "https://ca.jooble.org/api/JKEY" && joSent[0].method === "POST" && joSent[0].location === "Alberta" && joSent[0].page === 1 && joSent[0].ResultOnPage === 2 && !("datecreatedfrom" in joSent[0]), "Jooble request: Canadian endpoint, key in path, documented fields only");
assert(joSent.length === 2 && eq(joOut.map((v) => v.id), ["jooble:1", "jooble:3"]), "Jooble: pages until a short page, postings older than 30 days dropped");

const ASH = [ // shapes copied from the live Ashby boards of Neo Financial and Jobber (2026-12-03)
  { id: "a1", title: "Sales Representative", location: "Red Deer", address: { postalAddress: { addressRegion: "Alberta", addressCountry: "Canada", addressLocality: "Red Deer" } }, secondaryLocations: [], employmentType: "Contract", publishedAt: "2026-11-20T17:23:55.981+00:00", jobUrl: "https://jobs.ashbyhq.com/neofinancial/a1", isListed: true, descriptionPlain: "Sell cards.", shouldDisplayCompensationOnJobPostings: true, compensation: { compensationTierSummary: "CA$20 per hour • Offers Commission" }, department: "Sales" },
  { id: "a2", title: "Staff Software Engineer", location: "Toronto", address: { postalAddress: { addressRegion: "Ontario", addressCountry: "Canada", addressLocality: "Toronto" } }, secondaryLocations: [{ location: "Calgary", address: { postalAddress: { addressRegion: "Alberta", addressCountry: "Canada", addressLocality: "Calgary" } } }], employmentType: "FullTime", publishedAt: "2026-06-25T18:47:43.356+00:00", jobUrl: "https://jobs.ashbyhq.com/x/a2", isListed: true, descriptionPlain: "Build.", shouldDisplayCompensationOnJobPostings: false, compensation: {} },
  { id: "a3", title: "Advisor", location: "Canada", address: { postalAddress: { addressRegion: "Canada", addressCountry: "Canada", addressLocality: "Canda" } }, secondaryLocations: [], employmentType: "FullTime", publishedAt: "2026-11-01T00:00:00Z", jobUrl: "https://jobs.ashbyhq.com/x/a3", isListed: true },
];
const ash = ASH.map((j) => mapAshby(j, "Neo Financial", "neofinancial", NOW));
assert(ash[0].cidade === "Red Deer" && ash[0].salario_min === 20 && ash[0].salario_unidade === "hora" && ash[0].tipo_contrato === "temporario" && ash[0].id === "ashby:neofinancial:a1" && ash[0].fonte === "empresa", "Ashby mapping with compensation");
assert(ash[1].cidade === "Calgary" && ash[1].salario_min === null && ash[1].tipo_contrato === "integral", "Ashby: secondary Alberta location used, hidden pay not shown");
assert(ash[2] === null, "Ashby: Canada-wide posting without an Alberta location dropped");
const gh = mapGreenhouse({ id: 9, title: "Data Analyst", location: { name: "Calgary, AB" }, offices: [], absolute_url: "https://boards.greenhouse.io/x/jobs/9", content: "&lt;p&gt;Analyze &amp;amp; report&lt;/p&gt;", first_published: "2026-11-30T10:00:00-05:00", updated_at: "2026-12-02T10:00:00-05:00", company_name: "X Corp", departments: [{ name: "Data" }] }, "", "x", NOW);
assert(gh.empresa === "X Corp" && gh.cidade === "Calgary" && gh.resumo === "Analyze & report" && gh.publicada_em === "2026-11-30T15:00:00.000Z", "Greenhouse mapping");
const lv = mapLever({ id: "L1", text: "Millwright", categories: { location: "Edmonton, Alberta", commitment: "Full-time", team: "Plant" }, descriptionPlain: "Fix machines", hostedUrl: "https://jobs.lever.co/y/L1", createdAt: 1764500000000, salaryRange: { min: 40, max: 50, currency: "CAD", interval: "per-hour-wage" } }, "Y Ltd", "y", NOW);
assert(lv.cidade === "Edmonton" && lv.salario_unidade === "hora" && lv.tipo_contrato === "integral" && lv.id === "lever:y:L1", "Lever mapping");
let bad2 = false; try { empresas({ empresas: [{ nome: "Z", ats: "workday", slug: "z" }] }); } catch { bad2 = true; }
assert(bad2, "unknown ATS in empresas.json is rejected");
const srcs = buildSources((n) => ({ ADZUNA_APP_ID: "i", ADZUNA_APP_KEY: "k" })[n], json("../config/empresas.json"));
assert(srcs[0].key === "adzuna" && srcs[0].monthlyCalls === 2000 && !srcs.some((s) => s.key === "jooble") && srcs.filter((s) => s.completo).length === 3, "sources: Adzuna with keys, Jooble off without key, 3 company boards");

/* ---------- dedup ---------- */
const base = { titulo: "Line Cook", empresa: "Cafe Uno Ltd", cidade: "Calgary", fontes_extras: [] };
const older = { ...base, id: "jooble:1", fonte: "jooble", link: "https://jooble.org/1", publicada_em: "2026-12-01T00:00:00.000Z" };
const newer = { ...base, empresa: "Café Uno", id: "adzuna:1", fonte: "adzuna", link: "https://adzuna.ca/1", publicada_em: "2026-12-02T00:00:00.000Z" };
const d = dedupBatch([older, newer]);
const only = [...d.values()][0];
assert(d.size === 1 && only.id === "adzuna:1" && eq(only.fontes_extras, [{ fonte: "jooble", link: "https://jooble.org/1" }]), "same job from two sources: newest shown, other kept in fontes_extras (accents and Ltd ignored)");
const merged = mergeWithStored(dedupBatch([{ ...older, publicada_em: "2026-11-25T00:00:00.000Z", id: "jooble:2", link: "https://jooble.org/2" }]), [{ ...only, chave: [...d.keys()][0], publicada_em: new Date(only.publicada_em) }]);
assert(merged.length === 1 && merged[0].id === "adzuna:1" && merged[0].fontes_extras.length === 2 && merged[0]._novo === false, "older duplicate merged into the stored row");

/* ---------- pipeline ---------- */
function fakeDb(rows = []) {
  const db = { rows: new Map(rows.map((r) => [r.chave, r])), upserts: 0, sweeps: [], runs: [],
    lastSuccess: async () => null, callsUsed: async () => 0,
    stored: async (keys) => keys.filter((k) => db.rows.has(k)).map((k) => db.rows.get(k)),
    upsert: async (list) => { db.upserts++; for (const r of list) db.rows.set(r.chave, r); },
    sweep: async (key, ids) => { db.sweeps.push([key, ids]); let n = 0; for (const [k, r] of db.rows) if (r.id.startsWith(key + ":") && !ids.includes(r.id)) { db.rows.delete(k); n++; } return n; },
    expire: async () => 0, stampLmia: async () => { db.stamped = true; } };
  return db;
}
const fakeFetch = async (url) => {
  const u = String(url);
  if (u.includes("api.adzuna.com")) return reply({ results: [AZ("10"), AZ("11", { title: "Zzyzx Specialist", description: "Qwerty", category: { tag: "unknown" } })] });
  if (u.includes("jooble.org")) return reply({ error: "down" }, 500);
  if (u.includes("ashbyhq.com")) return reply({ jobs: ASH });
  throw new Error("unexpected " + u);
};
const goneRow = { chave: "old|neo financial|calgary", id: "ashby:neofinancial:gone", titulo: "Old", empresa: "Neo Financial", cidade: "Calgary", fonte: "empresa", link: "https://jobs.ashbyhq.com/x/gone", publicada_em: "2026-11-01T00:00:00Z", fontes_extras: [] };
let db = fakeDb([goneRow]);
const sources = [adzuna({ appId: "ID9", appKey: "SECRET-AZ" }), jooble({ apiKey: "SECRET-JO" }), ...empresas({ empresas: [{ nome: "Neo Financial", ats: "ashby", slug: "neofinancial" }] })];
let out = await runAggregation({ sources, classify, db, fetchImpl: fakeFetch, wait: noWait, now: NOW, log: () => {} });
assert(out.status === "done" && out.fontes.adzuna.ok && out.fontes.adzuna.vagas === 2 && out.fontes.jooble.ok === false && out.fontes.jooble.chamadas === 3 && out.fontes["ashby:neofinancial"].vagas === 2, "one source failing does not stop the others");
assert(!JSON.stringify(out).includes("SECRET"), "no secret in the run summary");
assert(db.upserts === 1 && out.novas === 4 && !db.rows.has(goneRow.chave) && out.removidas === 1 && db.stamped, "rows written, closed company posting removed, LMIA stamped");
assert(eq(out.outros, ["Zzyzx Specialist"]), "titles classified as Outros are reported");
assert([...db.rows.values()].every((r) => r.area && r.chave && !("_novo" in r)), "every stored row has area and key, no internal flags");

db = fakeDb([goneRow]);
out = await runAggregation({ sources, classify, db, fetchImpl: async () => reply({}, 503), wait: noWait, now: NOW, log: () => {} });
assert(out.status === "failed" && db.upserts === 0 && db.rows.has(goneRow.chave) && !db.sweeps.length, "every source failing: nothing written or removed");

db = fakeDb(); db.callsUsed = async () => 2000;
out = await runAggregation({ sources: [{ ...adzuna({ appId: "a", appKey: "b" }), monthlyCalls: 2000 }], classify, db, fetchImpl: async () => { throw new Error("must not call"); }, wait: noWait, now: NOW, log: () => {} });
assert(out.fontes.adzuna.erro === "cota mensal usada" && out.status === "failed", "monthly quota used: Adzuna is not called");

db = fakeDb();
out = await runAggregation({ sources, classify, db, fetchImpl: fakeFetch, wait: noWait, now: NOW, budgetMs: -1, log: () => {} });
assert(Object.values(out.fontes).every((f) => f.erro === "sem tempo nesta execução") && db.upserts === 0, "out of time: sources skipped, nothing written");
console.log("all aggregate tests passed");
