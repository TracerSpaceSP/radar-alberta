// Company career pages on public ATS job-board APIs (made for embedding a company's own openings; no key).
// One source per company in config/empresas.json. Each call returns the company's whole board, so the source is
// "completo": postings missing from a good fetch are closed at once instead of waiting for the 30-day expiry.
import { cityOf, cleanText, contractOf, isAlberta, isoDate, salaryOf, vaga } from "../lib/normalize.js";

const fromAddress = (a) => {
  const p = a?.postalAddress;
  if (!p) return null;
  const region = `${p.addressRegion ?? ""} ${p.addressCountry ?? ""}`;
  return /\b(alberta|ab)\b/i.test(region) ? (p.addressLocality ?? "") : null;
};

/** Ashby: https://api.ashbyhq.com/posting-api/job-board/{slug}?includeCompensation=true */
export function mapAshby(j, empresa, slug, now = new Date()) {
  if (j.isListed === false) return null;
  const spots = [{ location: j.location, address: j.address }, ...(j.secondaryLocations ?? [])];
  let cidade = null;
  for (const s of spots) {
    const c = fromAddress(s.address) ?? (isAlberta(s.location) ? cityOf(s.location) : null);
    if (c !== null) { cidade = c; break; }
  }
  if (cidade === null) return null;
  const pay = j.shouldDisplayCompensationOnJobPostings ? salaryOf(j.compensation?.compensationTierSummary) : null;
  return vaga({
    id: `ashby:${slug}:${j.id}`, titulo: j.title, empresa, resumo: j.descriptionPlain ?? j.descriptionHtml, cidade,
    salario: pay, tipo_contrato: contractOf(j.employmentType?.replace(/([a-z])([A-Z])/g, "$1 $2")),
    publicada_em: isoDate(j.publishedAt, now), link: j.jobUrl, fonte: "empresa",
    categoria_fonte: j.department ?? null,
  });
}

/** Greenhouse: https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true */
export function mapGreenhouse(j, empresa, slug, now = new Date()) {
  const places = [j.location?.name, ...(j.offices ?? []).map((o) => o.location || o.name)].filter(Boolean);
  const hit = places.find(isAlberta);
  if (!hit) return null;
  return vaga({
    id: `greenhouse:${slug}:${j.id}`, titulo: j.title, empresa: empresa || j.company_name, resumo: j.content,
    cidade: cityOf(hit), salario: null, tipo_contrato: null, publicada_em: isoDate(j.first_published ?? j.updated_at, now),
    link: j.absolute_url, fonte: "empresa", categoria_fonte: j.departments?.[0]?.name ?? null,
  });
}

/** Lever: https://api.lever.co/v0/postings/{slug}?mode=json */
export function mapLever(j, empresa, slug, now = new Date()) {
  const places = [j.categories?.location, ...(j.categories?.allLocations ?? [])].filter(Boolean);
  const hit = places.find(isAlberta);
  if (!hit) return null;
  const s = j.salaryRange;
  const salario = s && s.min != null && (!s.currency || s.currency === "CAD")
    ? { min: s.min, max: s.max ?? s.min, unidade: /hour/i.test(s.interval ?? "") ? "hora" : "ano" } : null;
  return vaga({
    id: `lever:${slug}:${j.id}`, titulo: j.text, empresa, resumo: j.descriptionPlain ?? cleanText(j.description),
    cidade: cityOf(hit), salario, tipo_contrato: contractOf(j.categories?.commitment), publicada_em: isoDate(j.createdAt, now),
    link: j.hostedUrl, fonte: "empresa", categoria_fonte: j.categories?.department ?? j.categories?.team ?? null,
  });
}

const ATS = {
  ashby: { url: (s) => `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(s)}?includeCompensation=true`, list: (d) => d?.jobs, map: mapAshby },
  greenhouse: { url: (s) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(s)}/jobs?content=true`, list: (d) => d?.jobs, map: mapGreenhouse },
  lever: { url: (s) => `https://api.lever.co/v0/postings/${encodeURIComponent(s)}?mode=json`, list: (d) => d, map: mapLever },
};

/** Sources for config/empresas.json: {"empresas": [{"nome": "Jobber", "ats": "ashby", "slug": "jobber"}]} */
export function empresas(config) {
  return (config?.empresas ?? []).map(({ nome, ats, slug }) => {
    const a = ATS[ats];
    if (!a || !slug) throw new Error(`empresas.json: unknown ats "${ats}" or missing slug for ${nome}`);
    return {
      key: `${ats}:${slug}`, fonte: "empresa", completo: true, secrets: [],
      async fetchJobs({ http, now = new Date() }) {
        const list = a.list(await http.getJson(a.url(slug), { headers: { Accept: "application/json" } }));
        if (!Array.isArray(list)) throw new Error(`${ats}:${slug}: unexpected response`);
        return list.map((j) => a.map(j, nome, slug, now)).filter(Boolean);
      },
    };
  });
}
