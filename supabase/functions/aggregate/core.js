// One aggregator run: fetch every source -> validate -> classify -> dedup -> merge with stored rows -> write
// -> close postings gone from complete sources -> expire old ones -> stamp LMIA employer history.
// A failing source keeps its earlier listings (nothing is deleted for it). When every source fails, nothing is written.
// The database is injected (deps.db), so the whole pipeline runs in Node tests with fakes.
import { createHttp, redact, sleep } from "./lib/http.js";
import { isValid } from "./lib/normalize.js";
import { dedupBatch, mergeWithStored } from "./lib/dedup.js";

export const EXPIRE_DAYS = 30;

/**
 * deps: {
 *   sources: [{ key, fonte, completo, secrets, monthlyCalls?, fetchJobs(ctx) }],
 *   classify: (vaga) => area | Promise<area>,
 *   db: { lastSuccess(key), callsUsed(key, days), stored(chaves), upsert(rows), sweep(key, keepIds), expire(days), stampLmia() },
 *   fetchImpl?, wait?, now?, budgetMs?, log?
 * }
 * Returns { status: "done" | "failed", fontes, novas, atualizadas, removidas, outros }.
 */
export async function runAggregation(deps) {
  const { sources, classify, db, fetchImpl = fetch, wait = sleep, log = console.log } = deps;
  const now = deps.now ?? new Date();
  const deadline = Date.now() + (deps.budgetMs ?? 100_000);
  const fontes = {}, vagas = [], outros = [], okComplete = [];

  for (const src of sources) {
    if (Date.now() > deadline) { // out of wall-clock time: this source keeps its listings until the next run
      fontes[src.key] = { ok: false, vagas: 0, chamadas: 0, erro: "sem tempo nesta execução" };
      continue;
    }
    const http = createHttp({ fetchImpl, wait });
    try {
      let maxCalls;
      if (src.monthlyCalls) {
        maxCalls = Math.max(0, src.monthlyCalls - (await db.callsUsed(src.key, 30)));
        if (maxCalls === 0) { fontes[src.key] = { ok: false, vagas: 0, chamadas: 0, erro: "cota mensal usada" }; continue; }
      }
      const since = await db.lastSuccess(src.key);
      const got = await src.fetchJobs({ http, since, maxCalls, deadline, wait, now });
      const good = got.filter(isValid);
      for (const v of good) {
        v.area = await classify(v);
        if (v.area === "Outros" && outros.length < 100) outros.push(v.titulo);
      }
      vagas.push(...good);
      if (src.completo) okComplete.push({ key: src.key, ids: good.map((v) => v.id) });
      fontes[src.key] = { ok: true, vagas: good.length, descartadas: got.length - good.length, chamadas: http.calls() };
    } catch (e) {
      const erro = redact(e?.message ?? e, src.secrets);
      fontes[src.key] = { ok: false, vagas: 0, chamadas: http.calls(), erro };
      log("fonte falhou", src.key, erro);
    }
  }

  const summary = { fontes, novas: 0, atualizadas: 0, removidas: 0, outros };
  if (sources.length && !Object.values(fontes).some((f) => f.ok)) return { status: "failed", ...summary };

  const batch = dedupBatch(vagas);
  const rows = mergeWithStored(batch, batch.size ? await db.stored([...batch.keys()]) : []);
  if (rows.length) await db.upsert(rows.map(({ _novo, ...r }) => r));
  summary.novas = rows.filter((r) => r._novo).length;
  summary.atualizadas = rows.length - summary.novas;
  for (const { key, ids } of okComplete) summary.removidas += await db.sweep(key, ids);
  summary.removidas += await db.expire(EXPIRE_DAYS);
  await db.stampLmia();
  if (outros.length) log("classificadas como Outros", JSON.stringify(outros.slice(0, 30)));
  return { status: "done", ...summary };
}
