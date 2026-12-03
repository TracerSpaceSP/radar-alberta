// Radar Alberta aggregator: Adzuna, Jooble and company career pages -> radar.listings, every 7 hours.
// pg_cron (radar.kick_listings, every 10 min) calls this only when a run is due; radar.claim_listing_run() keeps
// runs from overlapping. Keys are Edge Function secrets set by the project owner: ADZUNA_APP_ID, ADZUNA_APP_KEY,
// JOOBLE_API_KEY (optional). Without them only the company career pages run.
import postgres from "npm:postgres@3.4.5";
import { runAggregation } from "./core.js";
import { buildSources } from "./sources.js";
import { createClassifier } from "./lib/classify.js";
import { redact } from "./lib/http.js";
import mapa from "./config/mapa-categorias.json" with { type: "json" };
import palavras from "./config/palavras-chave.json" with { type: "json" };
import empresasConfig from "./config/empresas.json" with { type: "json" };

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false, idle_timeout: 20 });
const env = (name: string) => Deno.env.get(name) ?? "";
const classify = createClassifier({ mapa, palavras });

const db = {
  lastSuccess: async (key: string) =>
    (await sql`select max(started_at) t from radar.listing_runs where (fontes -> ${key}::text ->> 'ok')::boolean`)[0].t,
  callsUsed: async (key: string, days: number) =>
    (await sql`select coalesce(sum((fontes -> ${key}::text ->> 'chamadas')::int), 0)::int n from radar.listing_runs
               where started_at > now() - make_interval(days => ${days}::int)`)[0].n,
  stored: (chaves: string[]) => sql`
    select chave, id, titulo, empresa, cidade, provincia, area, resumo, salario_min::float8, salario_max::float8,
           salario_unidade, moeda, tipo_contrato, publicada_em, link, fonte, fontes_extras, categoria_fonte
    from radar.listings where chave = any(${chaves}::text[])`,
  upsert: async (rows: Record<string, unknown>[]) => {
    for (let i = 0; i < rows.length; i += 500) {
      await sql`
        insert into radar.listings (chave, id, titulo, empresa, cidade, provincia, area, resumo, salario_min, salario_max,
          salario_unidade, moeda, tipo_contrato, publicada_em, link, fonte, fontes_extras, categoria_fonte)
        select chave, id, titulo, coalesce(empresa, ''), coalesce(cidade, ''), coalesce(provincia, 'AB'), area, resumo,
          salario_min, salario_max, salario_unidade, coalesce(moeda, 'CAD'), tipo_contrato, publicada_em, link, fonte,
          coalesce(fontes_extras, '[]'), categoria_fonte
        from jsonb_to_recordset(${sql.json(rows.slice(i, i + 500))}) as x(chave text, id text, titulo text, empresa text,
          cidade text, provincia text, area text, resumo text, salario_min numeric, salario_max numeric, salario_unidade text,
          moeda text, tipo_contrato text, publicada_em timestamptz, link text, fonte text, fontes_extras jsonb, categoria_fonte text)
        on conflict (chave) do update set
          id = excluded.id, titulo = excluded.titulo, empresa = excluded.empresa, cidade = excluded.cidade, area = excluded.area,
          resumo = excluded.resumo, salario_min = excluded.salario_min, salario_max = excluded.salario_max,
          salario_unidade = excluded.salario_unidade, moeda = excluded.moeda, tipo_contrato = excluded.tipo_contrato,
          publicada_em = excluded.publicada_em, link = excluded.link, fonte = excluded.fonte,
          fontes_extras = excluded.fontes_extras, categoria_fonte = excluded.categoria_fonte, last_seen = now()`;
    }
  },
  sweep: async (key: string, ids: string[]) =>
    (await sql`delete from radar.listings where left(id, length(${key + ":"}::text)) = ${key + ":"}::text
               and not (id = any(${ids}::text[])) returning 1`).length,
  expire: async (days: number) =>
    (await sql`delete from radar.listings where publicada_em < now() - make_interval(days => ${days}::int)
               and last_seen < now() - interval '2 days' returning 1`).length,
  stampLmia: async () => { await sql`select radar.stamp_listings_lmia()`; },
};

async function run() {
  const [r] = await sql`select * from radar.claim_listing_run()`;
  if (!r?.id) return { ran: false };
  const sources = buildSources(env, empresasConfig);
  try {
    const out = await runAggregation({ sources, classify, db });
    await sql`update radar.listing_runs set status = ${out.status}, finished_at = now(), lease_until = null,
      fontes = ${sql.json(out.fontes)}, novas = ${out.novas}, atualizadas = ${out.atualizadas}, removidas = ${out.removidas},
      outros = ${out.outros}::text[], last_error = ${out.status === "failed" ? "todas as fontes falharam" : null}
      where id = ${r.id}`;
    return { ran: true, run: r.id, ...out, outros: out.outros.length };
  } catch (e) {
    const msg = redact((e as Error)?.message ?? e, sources.flatMap((s) => s.secrets));
    await sql`update radar.listing_runs set status = 'failed', finished_at = now(), lease_until = null, last_error = ${msg}
      where id = ${r.id}`;
    console.error("aggregate error", msg);
    return { ran: true, run: r.id, error: msg };
  }
}

// GET .../status: which sources this deployment would run (names only, never key values) and the last run.
async function status() {
  const sources = buildSources(env, empresasConfig).map((s) => s.key);
  const [last] = await sql`select id, status, started_at, finished_at, fontes, novas, removidas from radar.listing_runs order by id desc limit 1`;
  return { adzuna: sources.includes("adzuna"), jooble: sources.includes("jooble"), fontes: sources, ultima_coleta: last ?? null };
}

Deno.serve(async (req) => {
  if (req.method === "GET" && new URL(req.url).pathname.endsWith("/status")) {
    return new Response(JSON.stringify(await status()), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  // Answer at once; the run continues in the background up to the platform's wall-clock limit.
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(run().then((r) => console.log("aggregate", JSON.stringify(r))));
  return new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { "Content-Type": "application/json" } });
});
