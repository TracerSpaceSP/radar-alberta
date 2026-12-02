// Job Bank HTML parsing, ported from tools/scrape_jobbank.py, build_data.py and crawl_details.py.

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à",
  acirc: "â", ccedil: "ç", ocirc: "ô", ucirc: "û", icirc: "î", iuml: "ï", rsquo: "'", lsquo: "'", ldquo: '"',
  rdquo: '"', ndash: "–", mdash: "—", hellip: "…", Eacute: "É",
};

export function unescape(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return NAMED[e] ?? m;
  });
}

export const text = (s: string | undefined) =>
  unescape((s ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

const one = (rx: RegExp, s: string) => s.match(rx)?.[1] ?? "";

export type Card = {
  id: string; title: string; date: string; employer: string; location: string;
  salary: string; telework: string; lmia: string;
};

export function parseSearch(page: string): Card[] {
  const out: Card[] = [];
  const seen = new Set<string>();
  for (const m of page.matchAll(/<article id="article-(\d+)"[\s\S]*?<\/article>/g)) {
    const [b, id] = m;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: text(one(/<span class="noctitle">([\s\S]*?)<\/span>/, b)),
      date: text(one(/<li class="date">([\s\S]*?)<\/li>/, b)),
      employer: text(one(/<li class="business">([\s\S]*?)<\/li>/, b)),
      location: text(one(/<li class="location">([\s\S]*?)<\/li>/, b)).replace("Location ", ""),
      salary: text(one(/<li class="salary">([\s\S]*?)<\/li>/, b)).replace("Salary ", ""),
      telework: text(one(/<span class="telework">([\s\S]*?)<\/span>/, b)),
      lmia: one(/class="jobLMIAflag ([a-z]+)/, b) + " " +
        text(one(/class="jobLMIAflag[^"]*">([\s\S]*?)<\/span>\s*<input/, b)),
    });
  }
  return out;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
  "november", "december"];

/** "November 28, 2026" -> "2026-11-28" */
export function dateOf(s: string): string | null {
  const m = s.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  const mi = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  if (!m || mi < 0) return null;
  return `${m[3]}-${String(mi + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

export const cityOf = (loc: string) => loc.replace(/\s*\((AB|Alberta)\)\s*$/, "").trim();

const UNITS: [string, string][] = [["hour", "hour"], ["annual", "year"], ["year", "year"], ["month", "month"],
  ["bi-week", "biweek"], ["week", "week"]];
const PER_HOUR: Record<string, number> = { hour: 1, year: 1 / 2080, month: 12 / 2080, biweek: 26 / 2080, week: 52 / 2080 };

/** [min, max, unit, hourlyMin, hourlyMax] or null, same as build_data.salary(). */
export function salaryOf(raw: string): [number, number, string, number, number] | null {
  const s = raw.replaceAll(",", "");
  const nums = [...s.matchAll(/\$(\d+(?:\.\d+)?)/g)].map((m) => parseFloat(m[1]));
  const unit = UNITS.find(([k]) => s.toLowerCase().includes(k))?.[1];
  if (!nums.length || !unit) return null;
  const mn = nums[0], mx = nums[1] ?? nums[0], k = PER_HOUR[unit];
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return [mn, mx, unit, r2(mn * k), r2(mx * k)];
}

const KEEP = ["Languages", "Education", "Experience", "Tasks", "Certificates", "Cuisine", "Area of specialization",
  "Computer and technology", "Target audience", "Security and safety", "Work setting", "Supervision",
  "Equipment and machinery", "Transportation/travel", "Ability to supervise"];

export function parseDetail(page: string): { noc: string | null; requirements: string } {
  const noc = page.match(/'noc':\s*'(\d{5})'/)?.[1] ?? null;
  const a = page.indexOf("Overview"), b = page.indexOf("Who can apply");
  const body = a >= 0 && b > a ? page.slice(a, b) : page;
  const parts = body.split(/<h[34][^>]*>([\s\S]*?)<\/h[34]>/);
  const req: string[] = [];
  for (let i = 1; i < parts.length - 1; i += 2) {
    const head = text(parts[i]);
    if (!KEEP.some((k) => head.startsWith(k))) continue;
    const items = [...parts[i + 1].matchAll(/<(?:li|p)[^>]*>([\s\S]*?)<\/(?:li|p)>/g)]
      .map((m) => text(m[1])).filter((x) => x && x.length < 160);
    if (items.length) req.push(`${head}: ` + [...new Set(items)].join("; "));
  }
  return { noc, requirements: req.join(" | ").slice(0, 2400) };
}
