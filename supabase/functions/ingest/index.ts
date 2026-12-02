// Radar Alberta ingest: Job Bank LMIA postings for Alberta -> radar.jobs.
// pg_cron calls this every few minutes only while radar.tick_needed() is true; each call does one ~75 s slice
// (5 s between requests, per Job Bank's robots.txt) and the database lease keeps slices from overlapping.
// Phases of a run: search (all result pages) -> details (NOC + requirements of new postings) -> finalize (LMIA history).
import postgres from "npm:postgres@3.4.5";
import { cityOf, dateOf, parseDetail, parseSearch, salaryOf } from "./parse.ts";

const SEARCH = "https://www.jobbank.gc.ca/jobsearch/jobsearch?fsrc=32&fprov=AB&sort=D&page=";
const DETAIL = "https://www.jobbank.gc.ca/jobsearch/jobpostingtfw/";
const UA = "Mozilla/5.0 (compatible; RadarAlberta/1.0; +https://tracerspacesp.github.io/radar-alberta/)";
const DELAY_MS = 5_000;
const BUDGET_MS = 75_000; // + worst-case fetch (30 s, 10 s pause, 30 s) stays under the 150 s wall clock
const MAX_PAGES = 120;
const DETAILS_PER_RUN = 400; // backlog beyond this waits for the next run

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false, idle_timeout: 20 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Run = {
  id: number; phase: "search" | "details" | "finalize"; next_page: number; started_at: Date;
  jobs_seen: number; details_done: number;
};

// Job Bank is sometimes slow from cloud IPs: one retry after a pause, then let the run's error counter decide.
async function fetchText(url: string): Promise<{ status: number; body: string }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { "User-Agent": UA, "Accept-Language": "en-CA,en;q=0.9" }, signal: AbortSignal.timeout(30_000),
      });
      if (r.status >= 500 && attempt === 0) throw new Error(`HTTP ${r.status}`);
      return { status: r.status, body: r.status === 200 ? await r.text() : "" };
    } catch (e) {
      if (attempt > 0) throw e;
      await sleep(10_000);
    }
  }
}

async function searchSlice(run: Run, deadline: number) {
  let page = run.next_page;
  while (Date.now() < deadline && page <= MAX_PAGES) {
    const { status, body } = await fetchText(SEARCH + page);
    if (status !== 200) throw new Error(`search page ${page}: HTTP ${status}`);
    const cards = parseSearch(body);
    const ids = cards.map((c) => c.id);
    const fresh = ids.length
      ? (await sql`select count(*)::int n from radar.jobs where id = any(${ids}) and last_seen >= ${run.started_at}`)[0].n
      : 0;
    if (!cards.length || fresh === cards.length) {
      await expire(run);
      await sql`update radar.ingest_runs set phase = 'details', next_page = ${page} where id = ${run.id}`;
      return;
    }
    const rows = cards.map((c) => {
      const w = salaryOf(c.salary);
      return {
        id: c.id, title: c.title, employer: c.employer, city: cityOf(c.location), posted: dateOf(c.date),
        wage_min: w?.[0] ?? null, wage_max: w?.[1] ?? null, wage_unit: w?.[2] ?? null,
        wage_hour_min: w?.[3] ?? null, wage_hour_max: w?.[4] ?? null,
        telework: c.telework || null, lmia_status: /approv/i.test(c.lmia) ? "approved" : "requested",
      };
    });
    const inserted = await sql`
      insert into radar.jobs ${sql(rows)}
      on conflict (id) do update set
        title = excluded.title, employer = excluded.employer, city = excluded.city, posted = excluded.posted,
        wage_min = excluded.wage_min, wage_max = excluded.wage_max, wage_unit = excluded.wage_unit,
        wage_hour_min = excluded.wage_hour_min, wage_hour_max = excluded.wage_hour_max,
        telework = excluded.telework, lmia_status = excluded.lmia_status,
        last_seen = now(), active = true, closed_at = null
      returning (xmax = 0) as is_new`;
    const added = inserted.filter((r) => r.is_new).length;
    page++;
    await sql`update radar.ingest_runs set next_page = ${page}, pages_done = pages_done + 1, errors = 0,
      jobs_seen = jobs_seen + ${cards.length - fresh}, jobs_new = jobs_new + ${added} where id = ${run.id}`;
    await sleep(DELAY_MS);
  }
  if (page > MAX_PAGES) throw new Error(`stopped at ${MAX_PAGES} pages: pagination did not end`);
}

// Close postings that disappeared from the search, unless this run saw far fewer jobs than are active
// (a partial or blocked crawl must not wipe the table).
async function expire(run: Run) {
  const [{ seen, active }] = await sql`
    select (select jobs_seen from radar.ingest_runs where id = ${run.id}) seen,
           (select count(*)::int from radar.jobs where active) active`;
  if (seen < active * 0.5) {
    await sql`update radar.ingest_runs set last_error = ${`expiry skipped: saw ${seen} of ${active} active`}
      where id = ${run.id}`;
    return;
  }
  const closed = await sql`update radar.jobs set active = false, closed_at = now()
    where active and last_seen < ${run.started_at} returning id`;
  await sql`update radar.ingest_runs set jobs_closed = jobs_closed + ${closed.length} where id = ${run.id}`;
}

async function detailsSlice(run: Run, deadline: number) {
  while (Date.now() < deadline) {
    const left = DETAILS_PER_RUN - run.details_done;
    const todo = left > 0
      ? await sql`select id from radar.jobs where active and details_at is null order by posted desc nulls last limit 1`
      : [];
    if (!todo.length) {
      await sql`update radar.ingest_runs set phase = 'finalize' where id = ${run.id}`;
      return;
    }
    const id = todo[0].id as string;
    const { status, body } = await fetchText(DETAIL + id);
    if (status === 404) {
      await sql`update radar.jobs set active = false, closed_at = now(), details_at = now() where id = ${id}`;
    } else if (status === 200) {
      const d = parseDetail(body);
      await sql`update radar.jobs set noc = ${d.noc}, requirements = ${d.requirements}, details_at = now() where id = ${id}`;
    } else {
      throw new Error(`detail ${id}: HTTP ${status}`);
    }
    run.details_done++;
    await sql`update radar.ingest_runs set details_done = details_done + 1, errors = 0 where id = ${run.id}`;
    await sleep(DELAY_MS);
  }
}

async function finalize(run: Run) {
  await sql`select radar.refresh_lmia()`;
  await sql`update radar.ingest_runs set status = 'done', finished_at = now(), lease_until = null where id = ${run.id}`;
}

async function tick() {
  const deadline = Date.now() + BUDGET_MS;
  // Lease outlives the worst-case slice (75 s + 70 s fetch), so a cron tick never starts a second slice in parallel.
  const [run] = await sql<Run[]>`select * from radar.claim_tick(p_lease => interval '160 seconds')`;
  if (!run?.id) return { ran: false };
  try {
    if (run.phase === "search") await searchSlice(run, deadline);
    const [cur] = await sql<Run[]>`select * from radar.ingest_runs where id = ${run.id}`;
    if (cur.phase === "details") await detailsSlice(cur, deadline);
    const [end] = await sql<Run[]>`select * from radar.ingest_runs where id = ${run.id}`;
    if (end.phase === "finalize") await finalize(end);
    else await sql`update radar.ingest_runs set lease_until = null where id = ${run.id}`; // next tick continues
    return { ran: true, run: run.id };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 500);
    // errors counts consecutive failed slices (progress resets it). Three in a row: the run fails and
    // tick_needed() starts a fresh one after 1 hour.
    await sql`update radar.ingest_runs set errors = errors + 1, last_error = ${msg}, lease_until = null,
      status = case when errors + 1 >= 3 then 'failed' else status end,
      finished_at = case when errors + 1 >= 3 then now() else finished_at end
      where id = ${run.id}`;
    console.error("ingest error", msg);
    return { ran: true, run: run.id, error: msg };
  }
}

Deno.serve((req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  // Answer at once; the slice keeps running in the background up to the platform's wall-clock limit.
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(tick().then((r) => console.log("tick", JSON.stringify(r))));
  return new Response(JSON.stringify({ accepted: true }), { status: 202, headers: { "Content-Type": "application/json" } });
});
