"""Normalize scraped Job Bank postings + match employers against Alberta positive LMIA lists.
Usage: python -I build_data.py jobbank_ab_lmia.json lmia_ab.json site/jobs.json"""
import json, re, sys
from collections import Counter, defaultdict
from datetime import datetime

jobs_raw = json.load(open(sys.argv[1], encoding="utf-8"))
lmia = json.load(open(sys.argv[2], encoding="utf-8"))
out_path = sys.argv[3]

SUFFIX = r"\b(inc|incorporated|ltd|limited|corp|corporation|co|company|llp|lp|ulc|the|canada|alberta)\b"
def norm(name):
    n = name.lower().replace("&", " and ")
    n = re.sub(r"[^a-z0-9 ]", " ", n)
    n = re.sub(SUFFIX, " ", n)
    return re.sub(r"\s+", " ", n).strip()

def names(employer):
    parts = re.split(r"\s+(?:o/a|dba|d\.b\.a\.|operating as|c\.o\.b\.|carrying on business as)\s+|\s*/\s*", employer, flags=re.I)
    return {norm(p) for p in parts if norm(p)}

hist = defaultdict(lambda: {"pos": 0, "q": set(), "noc": Counter()})
for r in lmia:
    for k in names(r.get("Employer", "")):
        h = hist[k]
        try: h["pos"] += int(float(r.get("Approved Positions") or 0))
        except ValueError: pass
        h["q"].add(r["q"]); h["noc"][r.get("Occupation", "")] += 1

def salary(s):
    s = s.replace(",", "")
    nums = [float(x) for x in re.findall(r"\$(\d+(?:\.\d+)?)", s)]
    unit = next((u for k, u in [("hour", "hour"), ("annual", "year"), ("year", "year"), ("month", "month"), ("bi-week", "biweek"), ("week", "week")] if k in s.lower()), None)
    if not nums or not unit: return None
    mn, mx = nums[0], (nums[1] if len(nums) > 1 else nums[0])
    per_hour = {"hour": 1, "year": 1 / 2080, "month": 12 / 2080, "biweek": 26 / 2080, "week": 52 / 2080}[unit]
    return [mn, mx, unit, round(mn * per_hour, 2), round(mx * per_hour, 2)]

out, matched = [], 0
for j in jobs_raw:
    try: d = datetime.strptime(j["date"].strip(), "%B %d, %Y").strftime("%Y-%m-%d")
    except ValueError: d = ""
    city = re.sub(r"\s*\((AB|Alberta)\)\s*$", "", j["location"]).strip()
    h = None
    for k in names(j["employer"]):
        if k in hist: h = hist[k]; break
    if h: matched += 1
    lm = "approved" if "approv" in (j["lmia_class"] + j["lmia_text"]).lower() else "requested"
    out.append({
        "id": j["id"], "t": j["title"].strip(), "e": j["employer"], "c": city, "d": d,
        "w": salary(j["salary"]), "tw": j["telework"], "lm": lm,
        "hp": h["pos"] if h else 0, "hq": len(h["q"]) if h else 0,
    })

json.dump(out, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("jobs", len(out), "employer matched", matched)
print("lmia classes", Counter(x["lm"] for x in out))
print("no salary", sum(1 for x in out if not x["w"]))
print("top cities", Counter(x["c"] for x in out).most_common(70))
print("top titles", Counter(x["t"].lower() for x in out).most_common(30))
