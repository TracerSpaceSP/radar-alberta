"""Fetch each Job Bank posting page once and keep what matching needs: NOC 2021 code and the requirement sections.
Respects robots.txt crawl-delay (5 s), resumable, saves every 20 pages.
Usage: python crawl_details.py jobs.json details.json [cache_dir]"""
import html, json, os, re, sys, time, urllib.request

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
URL = "https://www.jobbank.gc.ca/jobsearch/jobpostingtfw/{}"
KEEP = ("Languages", "Education", "Experience", "Tasks", "Certificates", "Cuisine", "Area of specialization",
        "Computer and technology", "Target audience", "Security and safety", "Work setting", "Supervision",
        "Equipment and machinery", "Transportation/travel", "Ability to supervise")


def clean(s):
    s = re.sub(r"<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def parse(page):
    noc = re.search(r"'noc':\s*'(\d{5})'", page)
    a = page.find("Overview"); b = page.find("Who can apply")
    body = page[a:b] if a >= 0 and b > a else page
    parts = re.split(r"<h[34][^>]*>(.*?)</h[34]>", body, flags=re.S)
    req = []
    for i in range(1, len(parts) - 1, 2):
        head = clean(parts[i])
        if not head.startswith(KEEP):
            continue
        items = [clean(x) for x in re.findall(r"<(?:li|p)[^>]*>(.*?)</(?:li|p)>", parts[i + 1], re.S)]
        items = [x for x in items if x and len(x) < 160]
        if items:
            req.append(f"{head}: " + "; ".join(dict.fromkeys(items)))
    return {"n": noc.group(1) if noc else None, "r": " | ".join(req)[:2400]}


def fetch(jid):
    req = urllib.request.Request(URL.format(jid), headers={"User-Agent": UA, "Accept-Language": "en-CA,en;q=0.9"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=40) as r:
                return r.read().decode("utf-8", "ignore")
        except Exception as e:  # noqa: BLE001 - network hiccups: back off and retry
            if getattr(e, "code", None) == 404:
                return None
            time.sleep(10 * (attempt + 1))
    return None


def main():
    jobs, out = json.load(open(sys.argv[1], encoding="utf-8")), sys.argv[2]
    cache = sys.argv[3] if len(sys.argv) > 3 else None
    done = json.load(open(out, encoding="utf-8")) if os.path.exists(out) else {}
    todo = [j["id"] for j in jobs if j["id"] not in done]
    print(f"{len(done)} cached, {len(todo)} to fetch", flush=True)
    for k, jid in enumerate(todo, 1):
        local = cache and os.path.join(cache, f"{jid}.html")
        if local and os.path.exists(local):
            page = open(local, encoding="utf-8", errors="ignore").read()
        else:
            page = fetch(jid)
            time.sleep(5)
        done[jid] = parse(page) if page else {"n": None, "r": "", "gone": True}
        if k % 20 == 0 or k == len(todo):
            json.dump(done, open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
            print(f"{k}/{len(todo)} saved, with NOC: {sum(1 for v in done.values() if v.get('n'))}", flush=True)


if __name__ == "__main__":
    main()
