// Shared helpers that turn each source's raw fields into the Vaga schema. Pure functions, no I/O.
//
// Vaga: { id, titulo, empresa, cidade, provincia, area, resumo, salario_min, salario_max, salario_unidade, moeda,
//         tipo_contrato, publicada_em (ISO), link, fonte, fontes_extras: [{fonte, link}], categoria_fonte }

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", bull: "•", middot: "·" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === "#") {
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : " ";
  }
  return ENT[e.toLowerCase()] ?? m;
});

/** Plain text from HTML or entity-escaped HTML (Greenhouse double-escapes its content). */
export function cleanText(s) {
  if (s == null) return "";
  let t = decode(String(s));
  if (/<[a-z/!]/i.test(t)) t = decode(t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " "));
  return t.replace(/\s+/g, " ").trim();
}

/** About 250 characters, cut at a word boundary. */
export function summary(s, max = 250) {
  const t = cleanText(s);
  if (t.length <= max) return t || null;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–-]+$/, "") + "…";
}

/** Lowercase ASCII words for matching and dedup. */
export const norm = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

// Same suffixes radar.norm() drops, so "Jobber Inc." from one source meets "Jobber" from another.
const SUFFIX = /\b(inc|incorporated|ltd|limited|corp|corporation|co|company|llp|lp|ulc|the|canada|alberta)\b/g;
export const normCompany = (s) => norm(s).replace(SUFFIX, " ").replace(/\s+/g, " ").trim();

export const dedupKey = (v) => `${norm(v.titulo)}|${normCompany(v.empresa)}|${norm(v.cidade)}`;

// Alberta places that appear without the province ("Red Deer", "Lethbridge").
const AB_PLACES = ["calgary", "edmonton", "red deer", "lethbridge", "medicine hat", "grande prairie", "airdrie", "st albert",
  "sherwood park", "spruce grove", "leduc", "fort mcmurray", "wood buffalo", "okotoks", "cochrane", "camrose", "lloydminster",
  "brooks", "canmore", "banff", "cold lake", "fort saskatchewan", "beaumont", "stony plain", "sylvan lake", "chestermere",
  "strathmore", "high river", "lacombe", "wetaskiwin", "whitecourt", "hinton", "jasper", "drumheller", "olds", "innisfail",
  "slave lake", "peace river", "bonnyville", "edson", "rocky view", "parkland county", "strathcona county", "nisku", "acheson"];

/** True when a free-text location is in Alberta ("Calgary, AB", "Edmonton, Alberta", "Red Deer"). */
export function isAlberta(loc) {
  const t = ` ${norm(loc)} `;
  if (/ (alberta|ab) /.test(t)) return true;
  if (/ (bc|british columbia|on|ontario|sk|saskatchewan|mb|manitoba|qc|quebec|ns|nb|nl|pe|yt|nt|nu|usa|united states) /.test(t)) return false;
  return AB_PLACES.some((p) => t.includes(` ${p} `));
}

/** City part of "Calgary, AB" / "Calgary, Alberta, Canada"; "" when only the province is given. */
export function cityOf(loc) {
  const first = cleanText(loc).split(",")[0].trim();
  return /^(alberta|ab|canada|remote)$/i.test(first) ? "" : first;
}

/** integral | parcial | temporario | null, from any mix of "Full-time", "part_time", "Contract", "Temporary"... */
export function contractOf(...parts) {
  const t = norm(parts.filter(Boolean).join(" "));
  if (/\b(contract|temporary|temp|seasonal|casual|intern|internship|term)\b/.test(t)) return "temporario";
  if (/\b(part time|parttime)\b/.test(t)) return "parcial";
  if (/\b(full time|fulltime|permanent)\b/.test(t)) return "integral";
  return null;
}

/** Salary from free text: "$25 per hour", "CA$70K – CA$110K", "45,760". Returns {min, max, unidade} or null. */
export function salaryOf(text) {
  if (!text) return null;
  const t = String(text).toLowerCase().replace(/,/g, "");
  const nums = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(k)?\b/g)].map((m) => Number(m[1]) * (m[2] ? 1000 : 1)).filter((n) => n >= 10);
  if (!nums.length) return null;
  const min = Math.min(...nums.slice(0, 2)), max = Math.max(...nums.slice(0, 2));
  const unidade = /hour|hr\b|hourly|\/h\b/.test(t) ? "hora" : /year|annual|yr\b|\/y\b/.test(t) ? "ano" : max < 200 ? "hora" : max >= 10000 ? "ano" : null;
  return unidade ? { min, max, unidade } : null;
}

/** ISO date or null; dates in the future (clock skew at the source) become now. */
export function isoDate(x, now = new Date()) {
  if (x == null || x === "") return null;
  const d = typeof x === "number" ? new Date(x) : new Date(String(x));
  if (Number.isNaN(d.getTime())) return null;
  return (d > now ? now : d).toISOString();
}

/** Drop records that cannot be shown: no title, no https link, no date. */
export function isValid(v) {
  return Boolean(v && v.titulo && v.publicada_em && /^https:\/\/[^\s]+$/.test(v.link || ""));
}

export function vaga(fields) {
  return {
    id: fields.id, titulo: cleanText(fields.titulo), empresa: cleanText(fields.empresa), cidade: fields.cidade || "",
    provincia: "AB", area: null, resumo: summary(fields.resumo), salario_min: fields.salario?.min ?? null,
    salario_max: fields.salario?.max ?? null, salario_unidade: fields.salario?.unidade ?? null, moeda: "CAD",
    tipo_contrato: fields.tipo_contrato ?? null, publicada_em: fields.publicada_em, link: fields.link, fonte: fields.fonte,
    fontes_extras: [], categoria_fonte: fields.categoria_fonte ?? null,
  };
}
