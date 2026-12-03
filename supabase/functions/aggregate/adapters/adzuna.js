// Adzuna Canada search API (https://developer.adzuna.com). Free key: "intended for evaluating the API"; limits are
// shown in the account. Every displayed listing must carry the "Adzuna" label linked to adzuna.ca (done by the page),
// and redirect_url is used as given.
// Incremental: newest first, only the days since the last good run (+3 days of slack for Adzuna's crawl lag).
import { cityOf, contractOf, isoDate, vaga } from "../lib/normalize.js";

const BASE = "https://api.adzuna.com/v1/api/jobs/ca/search/";
const DAY = 86_400_000;

export function mapAdzuna(r, now = new Date()) {
  const area = Array.isArray(r.location?.area) ? r.location.area : [];
  if (area.length >= 2 && !/^alberta$/i.test(area[1])) return null; // "where" can match outside the province
  const salario = r.salary_is_predicted === "1" || r.salary_is_predicted === 1 || r.salary_min == null
    ? null // Adzuna's own estimates are not the employer's offer
    : { min: Number(r.salary_min), max: Number(r.salary_max ?? r.salary_min), unidade: Number(r.salary_max ?? r.salary_min) < 200 ? "hora" : "ano" };
  return vaga({
    id: `adzuna:${r.id}`, titulo: r.title, empresa: r.company?.display_name, resumo: r.description,
    cidade: area.length >= 3 ? area[area.length - 1] : cityOf(r.location?.display_name),
    salario, tipo_contrato: contractOf(r.contract_type, r.contract_time), publicada_em: isoDate(r.created, now),
    link: r.redirect_url, fonte: "adzuna", categoria_fonte: r.category?.tag ?? null,
  });
}

export function adzuna({ appId, appKey, perPage = 50, maxPages = 15, gapMs = 2600 }) {
  return {
    key: "adzuna", fonte: "adzuna", completo: false, secrets: [appId, appKey],
    async fetchJobs({ http, since, maxCalls = maxPages, deadline = Infinity, wait, now = new Date() }) {
      const days = since ? Math.min(30, Math.max(1, Math.ceil((now - new Date(since)) / DAY) + 3)) : 30;
      const out = [];
      for (let page = 1; page <= Math.min(maxPages, maxCalls); page++) {
        if (Date.now() > deadline) break;
        const qs = new URLSearchParams({
          app_id: appId, app_key: appKey, results_per_page: String(perPage), where: "Alberta",
          max_days_old: String(days), sort_by: "date", "content-type": "application/json",
        });
        const data = await http.getJson(`${BASE}${page}?${qs}`, { headers: { Accept: "application/json" } });
        const results = Array.isArray(data?.results) ? data.results : [];
        for (const r of results) { const v = mapAdzuna(r, now); if (v) out.push(v); }
        if (results.length < perPage) break;
        await wait(gapMs); // free tier: about 25 calls a minute
      }
      return out;
    },
  };
}
