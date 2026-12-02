"""Ranking used by the site (mirrors computeMatches/eligibility in index.html). The model only scores fit; order is decided here.
Usage: python rank.py <jobs_input.json> <profile.json> <eval.json> [old]"""
import json, sys
from datetime import date

LOW_WAGE, PAUSE = 36, {"Calgary", "Edmonton"}
TODAY = date(2026, 12, 2)
W_FIT = {"skills": .30, "experience": .25, "seniority": .15, "credentials": .15, "language": .05, "preferences": .10}
clamp = lambda v: max(0, min(100, round(v)))
HOURS = {"hour": 1, "year": 2080, "month": 2080 / 12, "week": 40, "biweek": 80}


def hourly(j):
    return (j["salary_max"] or 0) / HOURS.get(j["salary_unit"], 1) if j.get("salary_unit") else 0


def eligibility(j, status, noc_hist=0, cand_nocs=()):
    h = hourly(j); pause = h and h < LOW_WAGE and j["city"] in PAUSE
    if status == "citizen_pr":
        return 100
    if status == "open_permit":
        return clamp(75 + 15 + (10 if noc_hist else 0))
    if status == "needs_lmia":
        return clamp((45 if j["lmia_status"] == "approved" else 35) + (15 if noc_hist else 0) - (30 if pause else 0))
    s = 25 + (15 if noc_hist else 0) - (20 if pause else 0)
    n = j.get("noc21")
    if n:
        s += 10 if n[1] in "0123" else 0          # TEER 0-3
        s += 20 if n in cand_nocs else 0           # posting NOC matches the candidate's likely NOC
    return clamp(s)


def salary_score(j, min_year):
    h = hourly(j)
    if not h:
        return 40
    s = clamp(h / LOW_WAGE * 75)                   # Alberta median wage = 75, $48/h = 100
    return clamp(s * 0.6) if min_year and h * 2080 < min_year else s


def recency(posted):
    days = (TODAY - date.fromisoformat(posted)).days
    return clamp(100 * 0.5 ** (days / 45))         # half-life of 45 days


def final_new(j, s, flags, status, min_year, noc_hist, cand_nocs, cities=()):
    # preferences is recomputed from the current filters, as the site does
    s = {**s, "preferences": (50 if not cities or j["city"] in cities else 0) + (50 if not min_year or hourly(j) * 2080 >= min_year else 0)}
    fit = sum(W_FIT[k] * s[k] for k in W_FIT)
    elig = eligibility(j, status, noc_hist, cand_nocs)
    f = 0.50 * fit + 0.25 * elig + 0.15 * salary_score(j, min_year) + 0.10 * recency(j["posted"])
    cap = s["credentials"] == 0
    if cap:
        f = min(f, 40)                             # a missing hard requirement caps the job
    if "citizen_or_pr_only" in flags and status != "citizen_pr":
        f *= 0.2
    return clamp(f), clamp(fit), elig, cap


def final_old(j, s, status, min_year, noc_hist):
    fit = sum(W_FIT[k] * s[k] for k in W_FIT)
    h = hourly(j); pause = h and h < LOW_WAGE and j["city"] in PAUSE
    if status == "needs_lmia":
        elig = clamp(35 + (25 if noc_hist else 0) - (30 if pause else 0))
    elif status == "open_permit":
        elig = clamp(90 + (10 if noc_hist else 0))
    else:
        elig = clamp(25 + (15 if noc_hist else 0))
    days = (TODAY - date.fromisoformat(j["posted"])).days
    sal = 100 if not min_year else clamp(h * 2080 / min_year * 100)
    return clamp(0.55 * fit + 0.30 * elig + 0.10 * clamp(100 - days * 3) + 0.05 * sal)


if __name__ == "__main__":
    inp, prof, ev = (json.load(open(p, encoding="utf-8")) for p in sys.argv[1:4])
    hist = {j["id"]: j["hp"] for j in json.load(open(sys.argv[4], encoding="utf-8"))}
    prefs = inp["preferences"]; jobs = {j["job_id"]: j for j in inp["jobs"]}
    nocs = {n["code"] for n in prof["noc21_candidates"]}
    rows = []
    for e in ev["evaluations"]:
        j = jobs[e["job_id"]]
        new, fit, elig, cap = final_new(j, e["scores"], e["red_flags"], prefs["work_status"], prefs["min_salary_cad_year"], hist[j["job_id"]], nocs, prefs["preferred_cities"])
        rows.append((new, final_old(j, e["scores"], prefs["work_status"], prefs["min_salary_cad_year"], hist[j["job_id"]]), fit, elig, cap, j, e))
    rows.sort(key=lambda r: -r[0])
    for new, old, fit, elig, cap, j, e in rows:
        print(f"{new:3d} (antes {old:3d}) fit {fit:3d} sinais {elig:3d}{' CAP' if cap else ''}  {j['title'][:40]:40s} {j['city'][:14]:14s} ${hourly(j):.2f}/h  {j['posted']}  {','.join(e['red_flags'])}")
