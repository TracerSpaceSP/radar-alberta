"""Run the 3 fictitious resumes (data/cv) through the deployed agents and compare with the Claude Sonnet 5.5
baseline stored in data/samples.json. Each run costs real Gemini tokens (~6 calls).
Usage: python tools/eval_agents.py [out.json] [--api URL]"""
import base64, json, math, re, sys, time, urllib.error, urllib.request

API = "https://scmqntgxetacfnyqgwbr.supabase.co/functions/v1/agents"
if "--api" in sys.argv:
    API = sys.argv[sys.argv.index("--api") + 1]
OUT = next((a for a in sys.argv[1:] if a.endswith(".json")), None)
CV = {"cv1": "data/cv/cv1_cozinheiro.txt", "cv2": "data/cv/cv2_desenvolvedora.txt", "cv3": "data/cv/cv3_tecnica_enfermagem.txt"}
W = {"skills": .30, "experience": .25, "seniority": .15, "credentials": .15, "language": .05}  # preferences: set by the site


def post(path, body):
    req = urllib.request.Request(API + path, json.dumps(body).encode(), {"Content-Type": "application/json", "Origin": "https://tracerspacesp.github.io"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, timeout=150) as r:
            return json.load(r), round(time.time() - t0, 1)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{path}: HTTP {e.code} {e.read().decode('utf-8', 'ignore')[:300]}")


def fit(s):
    return sum(w * s[k] for k, w in W.items()) / sum(W.values())


def spearman(a, b):
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        i = 0
        while i < len(order):
            j = i
            while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
                j += 1
            for k in range(i, j + 1):
                r[order[k]] = (i + j) / 2
            i = j + 1
        return r
    ra, rb = ranks(a), ranks(b)
    ma, mb = sum(ra) / len(ra), sum(rb) / len(rb)
    num = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    den = math.sqrt(sum((x - ma) ** 2 for x in ra) * sum((y - mb) ** 2 for y in rb))
    return round(num / den, 2) if den else None


def pii_leaks(cv_text, profile):
    blob = json.dumps(profile, ensure_ascii=False).lower()
    first = cv_text.strip().splitlines()[0].strip().lower()              # name line of the fictitious resume
    hits = [w for w in first.split() if len(w) > 3 and re.search(rf"\b{re.escape(w)}\b", blob)]
    hits += re.findall(r"[\w.+-]+@[\w-]+\.\w+", blob) + re.findall(r"\+\d[\d\s-]{7,}", blob)
    return hits


samples = json.load(open("data/samples.json", encoding="utf-8"))
report = {}
for key, path in CV.items():
    base, text = samples[key], open(path, encoding="utf-8").read()
    prof, t1 = post("/profile", {"file": base64.b64encode(text.encode()).decode(), "media_type": "text/plain"})
    ids = [e["job_id"] for e in base["evaluations"]]
    out, t2 = post("/match", {"profile": prof, "preferences": base["prefs"], "job_ids": ids})
    g = {e["job_id"]: e for e in out["evaluations"]}
    s = {e["job_id"]: e for e in base["evaluations"]}
    common = [i for i in ids if i in g]                                  # closed postings drop out of the live DB
    fs, fg = [fit(s[i]["scores"]) for i in common], [fit(g[i]["scores"]) for i in common]
    top = lambda d: [i for i in sorted(common, key=lambda i: -fit(d[i]["scores"]))[:3]]
    texts = [t for i in common for t in g[i]["reasons"] + g[i]["gaps"]]
    report[key] = {
        "label": base["label"], "seconds": {"profile": t1, "match": t2}, "jobs_compared": len(common),
        "noc_gemini": [n["code"] for n in prof["noc21_candidates"]], "noc_sonnet": [n["code"] for n in base["profile"]["noc21_candidates"]],
        "seniority": [prof["seniority"], base["profile"]["seniority"]],
        "years": [prof["total_years_experience"], base["profile"]["total_years_experience"]],
        "spearman_fit": spearman(fs, fg), "mean_abs_diff_fit": round(sum(abs(a - b) for a, b in zip(fs, fg)) / len(common), 1),
        "top3_overlap": len(set(top(s)) & set(top(g))),
        "flags_diff": {i: [s[i]["red_flags"], g[i]["red_flags"]] for i in common if sorted(s[i]["red_flags"]) != sorted(g[i]["red_flags"])},
        "credential_zero": [sum(1 for i in common if s[i]["scores"]["credentials"] == 0), sum(1 for i in common if g[i]["scores"]["credentials"] == 0)],
        "uses_voce": sum(1 for t in texts if re.search(r"\bvocê\b", t, re.I)), "gendered": sum(1 for t in texts if re.search(r"\b(o|a) candidat[oa]\b", t, re.I)),
        "english_lines": sum(1 for t in texts if re.search(r"\b(the|you|your|with|and)\b", t) and not re.search(r"[ãçéêóõí]", t)),
        "pii_leaks": pii_leaks(text, prof),
        "profile": prof, "evaluations": out["evaluations"],
    }
    r = report[key]
    print(f"{key} {r['label']}: perfil {t1}s, match {t2}s | NOC G {r['noc_gemini']} x S {r['noc_sonnet']} | "
          f"senioridade {r['seniority']} anos {r['years']} | spearman {r['spearman_fit']} | dif média {r['mean_abs_diff_fit']} | "
          f"top3 em comum {r['top3_overlap']}/3 | flags divergentes {len(r['flags_diff'])} | credencial=0 S/G {r['credential_zero']} | "
          f"'você' {r['uses_voce']} gênero {r['gendered']} inglês {r['english_lines']} | PII {r['pii_leaks']}")
if OUT:
    json.dump(report, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
