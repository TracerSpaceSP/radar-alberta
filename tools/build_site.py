"""Build index.html from src/template.html and data/. Run from the repo root:
    python tools/build_site.py [--supabase URL --key PUBLISHABLE_KEY] [--api AGENTS_URL]
The page embeds data/ as a fallback and, in the browser, loads the live list from Supabase (RPC radar_jobs).
Defaults point at the project's Supabase; env vars RADAR_SUPABASE_URL, RADAR_SUPABASE_KEY and RADAR_API_URL override.
The key is the *publishable* key (safe in a browser): it can only call the read-only RPC."""
import argparse, json, os

ap = argparse.ArgumentParser()
SUPABASE = "https://scmqntgxetacfnyqgwbr.supabase.co"
ap.add_argument("--supabase", default=os.environ.get("RADAR_SUPABASE_URL") or SUPABASE)
ap.add_argument("--key", default=os.environ.get("RADAR_SUPABASE_KEY") or "sb_publishable_bAc1rgMVo205CpSQMmpBJg_LNxD4ILl")
ap.add_argument("--api", default=os.environ.get("RADAR_API_URL") or None, help="agents function URL; default <supabase>/functions/v1/agents")
ap.add_argument("--data-date", default=None, help="date the jobs were collected (YYYY-MM-DD)")
args = ap.parse_args()
api = (args.api if args.api is not None else args.supabase.rstrip("/") + "/functions/v1/agents").rstrip("/")

jobs = json.load(open("data/jobs.json", encoding="utf-8"))
details = json.load(open("data/details.json", encoding="utf-8")) if os.path.exists("data/details.json") else {}
towns = json.load(open("data/towns.json", encoding="utf-8"))
samples = json.load(open("data/samples.json", encoding="utf-8"))
meta = json.load(open("data/meta.json", encoding="utf-8"))
collected = args.data_date or meta["collected"]

live = []
for j in jobs:
    d = details.get(j["id"], {})
    if d.get("gone"):
        continue                                   # posting removed from Job Bank
    live.append({**j, "n": d.get("n")})

safe = lambda o: json.dumps(o, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
br = "/".join(reversed(collected.split("-")))
page = (open("src/template.html", encoding="utf-8").read()
        .replace("__JOBS__", safe(live)).replace("__TOWNS__", safe(towns)).replace("__SAMPLES__", safe(samples))
        .replace("__API_URL__", api).replace("__SUPABASE_URL__", args.supabase.rstrip("/")).replace("__SUPABASE_KEY__", args.key)
        .replace("__DATA_DATE__", br))
assert "__" not in page.split("<script>")[-1].split("</script>")[0].replace("__proto__", ""), "unfilled placeholder"
open("index.html", "w", encoding="utf-8").write(page)
print(f"index.html: {len(live)} jobs, {sum(1 for j in live if j['n'])} with NOC, supabase={args.supabase}, api={api or 'off'}")

# vagas.html: the aggregator page (Adzuna, Jooble, company career pages); reads RPC radar_listings live, no snapshot.
agg = (open("src/vagas.html", encoding="utf-8").read()
       .replace("__SUPABASE_URL__", args.supabase.rstrip("/")).replace("__SUPABASE_KEY__", args.key))
assert "__SUPABASE" not in agg, "unfilled placeholder in vagas.html"
open("vagas.html", "w", encoding="utf-8").write(agg)
print("vagas.html: reads radar_listings from", args.supabase)
