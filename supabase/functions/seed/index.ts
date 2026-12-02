// One-off loader: copies the 2026-12-01 snapshot (data/*.json in the public repo) into the radar schema.
// Idempotent: LMIA rows are replaced, jobs are only inserted when missing, details only fill empty rows.
// After the first run it is redeployed as a stub (see README).
import postgres from "npm:postgres@3.4.5";

const RAW = "https://raw.githubusercontent.com/TracerSpaceSP/radar-alberta/main/data/";
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });
const int = (v: unknown) => { const n = Math.round(parseFloat(String(v ?? ""))); return Number.isFinite(n) ? n : null; };
const get = async (f: string) => { const r = await fetch(RAW + f); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); };

async function seed() {
  const [lmia, jobs, details] = await Promise.all([get("lmia_ab.json"), get("jobs.json"), get("details.json")]);
  const lmiaRows = (lmia as Record<string, string>[]).map((r) => ({
    quarter: r.q, stream: r["Program Stream"] || null, employer: r.Employer || "", address: r.Address || null,
    occupation: r.Occupation || null, approved_lmias: int(r["Approved LMIAs"]), approved_positions: int(r["Approved Positions"]),
  })).filter((r) => r.employer);
  // deno-lint-ignore no-explicit-any
  const jobRows = (jobs as any[]).map((j) => ({
    id: j.id, title: j.t, employer: j.e, city: j.c, posted: j.d || null,
    wage_min: j.w?.[0] ?? null, wage_max: j.w?.[1] ?? null, wage_unit: j.w?.[2] ?? null,
    wage_hour_min: j.w?.[3] ?? null, wage_hour_max: j.w?.[4] ?? null,
    telework: j.tw || null, lmia_status: j.lm === "approved" ? "approved" : "requested",
  }));
  // deno-lint-ignore no-explicit-any
  const detRows = Object.entries(details as Record<string, any>).map(([id, d]) => ({
    id, noc: d.n ?? null, requirements: d.r ?? "", gone: !!d.gone,
  }));

  return await sql.begin(async (tx) => {
    await tx`truncate radar.lmia_positive`;
    for (let i = 0; i < lmiaRows.length; i += 1000) await tx`insert into radar.lmia_positive ${tx(lmiaRows.slice(i, i + 1000))}`;
    let added = 0;
    for (let i = 0; i < jobRows.length; i += 500) {
      added += (await tx`insert into radar.jobs ${tx(jobRows.slice(i, i + 500))} on conflict (id) do nothing returning id`).length;
    }
    const filled = await tx`
      update radar.jobs j set noc = d.noc, requirements = d.requirements, details_at = now(),
        active = j.active and not d.gone, closed_at = case when d.gone then now() else j.closed_at end
      from jsonb_to_recordset(${tx.json(detRows)}) as d(id text, noc text, requirements text, gone boolean)
      where j.id = d.id and j.details_at is null returning j.id`;
    const [{ refresh_lmia }] = await tx`select radar.refresh_lmia()`;
    return { lmia: lmiaRows.length, jobs_added: added, details: filled.length, lmia_stamped: refresh_lmia };
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  try {
    return Response.json(await seed());
  } catch (e) {
    return Response.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
});
