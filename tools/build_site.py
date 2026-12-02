"""Build index.html from src/template.html and data/. Run from the repo root:
    python tools/build_site.py [--api https://radar-alberta-api.<conta>.workers.dev]
The API URL can also come from the RADAR_API_URL environment variable (used by the GitHub Action)."""
import argparse, json, os
from datetime import date

ap = argparse.ArgumentParser()
ap.add_argument("--api", default=os.environ.get("RADAR_API_URL", ""))
ap.add_argument("--data-date", default=None, help="date the jobs were collected (YYYY-MM-DD)")
args = ap.parse_args()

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
        .replace("__API_URL__", args.api.rstrip("/")).replace("__TODAY__", date.today().isoformat())
        .replace("__DATA_DATE__", br))
assert "__" not in page.split("<script>")[-1].split("</script>")[0].replace("__proto__", ""), "unfilled placeholder"
open("index.html", "w", encoding="utf-8").write(page)
print(f"index.html: {len(live)} jobs, {sum(1 for j in live if j['n'])} with NOC, api={'on' if args.api else 'off'}")
