// Jooble REST API, Canada. Off until JOOBLE_API_KEY is set.
// Format from Jooble's "REST API Documentation" (help.jooble.org, article 60001448238, 11/2026):
//   POST https://<country>.jooble.org/api/{key}  body {keywords, location, page, ResultOnPage, ...}
//   -> {totalCount, jobs: [{id, title, location, snippet, salary, source, type, link, company, updated}]}
// A key from jooble.org covers only the US: request the key at ca.jooble.org/api/about for Canadian jobs.
// Free plan: 100 requests a day per key, reset at midnight UTC. The API has no date filter (none is documented),
// so postings older than the window are dropped here. Jooble's terms forbid republishing its content without
// written permission: turn it on only with that approval.
import { cityOf, contractOf, isAlberta, isoDate, salaryOf, vaga } from "../lib/normalize.js";

const DAY = 86_400_000;
const ENDPOINT = "https://ca.jooble.org/api/";

// "2023-09-15T12:55:35.3870000" carries no zone: read it as UTC.
const utc = (s) => (typeof s === "string" && /T\d{2}:\d{2}/.test(s) && !/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s + "Z" : s);

export function mapJooble(r, now = new Date()) {
  if (r.location && !isAlberta(r.location)) return null;
  const pay = /\b(?!CAD\b)[A-Z]{3}\b/.test(r.salary ?? "") ? null : salaryOf(r.salary); // other currencies: skip
  return vaga({
    id: `jooble:${r.id}`, titulo: r.title, empresa: r.company, resumo: r.snippet, cidade: cityOf(r.location),
    salario: pay, tipo_contrato: contractOf(r.type), publicada_em: isoDate(utc(r.updated), now),
    link: r.link, fonte: "jooble", categoria_fonte: null,
  });
}

export function jooble({ apiKey, maxPages = 5, perPage = 50, gapMs = 1000 }) {
  return {
    key: "jooble", fonte: "jooble", completo: false, secrets: [apiKey],
    async fetchJobs({ http, since, maxCalls = maxPages, deadline = Infinity, wait, now = new Date() }) {
      const from = since ? new Date(since) - 3 * DAY : now - 30 * DAY;
      const out = [];
      for (let page = 1; page <= Math.min(maxPages, maxCalls); page++) {
        if (Date.now() > deadline) break;
        const data = await http.getJson(ENDPOINT + apiKey, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keywords: "", location: "Alberta", page, ResultOnPage: perPage }),
        });
        const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
        for (const r of jobs) {
          const v = mapJooble(r, now);
          if (v && new Date(v.publicada_em) >= from) out.push(v);
        }
        if (jobs.length < perPage) break;
        await wait(gapMs);
      }
      return out;
    },
  };
}
