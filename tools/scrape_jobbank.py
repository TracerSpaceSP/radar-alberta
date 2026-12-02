"""Collect Job Bank LMIA (fsrc=32) postings for Alberta from the public search pages.
Respects robots.txt crawl-delay (5 s). Output: jobbank_ab_lmia.json"""
import html, json, re, sys, time, urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
BASE = "https://www.jobbank.gc.ca/jobsearch/jobsearch?fsrc=32&fprov=AB&sort=D&page={}"
OUT = sys.argv[1]

def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-CA,en;q=0.9"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "ignore")
        except Exception as e:
            print(f"  retry {attempt + 1}: {e}", flush=True)
            time.sleep(10 * (attempt + 1))
    raise RuntimeError(f"failed: {url}")

def txt(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s or ""))).strip()

def one(rx, s):
    m = re.search(rx, s, re.S)
    return m.group(1) if m else ""

jobs, seen, page = [], set(), 1
while page <= 80:
    t = get(BASE.format(page))
    arts = re.findall(r'<article id="article-(\d+)".*?</article>', t, re.S)
    blocks = re.findall(r'(<article id="article-\d+".*?</article>)', t, re.S)
    new = 0
    for jid, b in zip(arts, blocks):
        if jid in seen:
            continue
        seen.add(jid); new += 1
        lm = one(r'class="jobLMIAflag ([a-z]+)', b)
        jobs.append({
            "id": jid,
            "title": txt(one(r'<span class="noctitle">(.*?)</span>', b)),
            "date": txt(one(r'<li class="date">(.*?)</li>', b)),
            "employer": txt(one(r'<li class="business">(.*?)</li>', b)),
            "location": txt(one(r'<li class="location">(.*?)</li>', b)).replace("Location ", ""),
            "salary": txt(one(r'<li class="salary">(.*?)</li>', b)).replace("Salary ", ""),
            "telework": txt(one(r'<span class="telework">(.*?)</span>', b)),
            "lmia_class": lm,
            "lmia_text": txt(one(r'class="jobLMIAflag[^"]*">(.*?)</span>\s*<input', b)),
            "url": f"https://www.jobbank.gc.ca/jobsearch/jobpostingtfw/{jid}",
        })
    print(f"page {page}: {len(arts)} articles, {new} new, total {len(jobs)}", flush=True)
    if not arts or new == 0:
        break
    page += 1
    time.sleep(5)

json.dump(jobs, open(OUT, "w", encoding="utf-8"), ensure_ascii=False)
print("saved", len(jobs))
