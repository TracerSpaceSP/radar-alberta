// Area classifier, isolated so it can be swapped for a model later (free Gemini or Ollama: job titles are not
// personal data). Contract: classify(vaga) -> one of AREAS (sync or async; the pipeline awaits it).
//
// 1. The source's own category, when config/mapa-categorias.json maps it (Adzuna category.tag).
// 2. Otherwise keywords from config/palavras-chave.json: each matched term scores its word count
//    (title x3, summary x1), so "solutions architect" (Tecnologia, 2) beats "architect" (Engenharia, 1).
//    A term ending in * matches as a prefix ("agricultur*"). Ties go to the area listed first.
// 3. Nothing matched: "Outros" (the pipeline logs those titles).
import { norm } from "./normalize.js";

export const AREAS = ["Tecnologia", "Saúde", "Engenharia", "Petróleo Gás e Energia", "Construção e Ofícios",
  "Administrativo e Finanças", "Vendas e Atendimento", "Logística e Transporte", "Hotelaria e Alimentação", "Educação",
  "Agricultura", "Outros"];

export function createClassifier({ mapa = {}, palavras = {} } = {}) {
  for (const [fonte, m] of Object.entries(mapa)) {
    for (const [cat, area] of Object.entries(m)) {
      if (area !== null && !AREAS.includes(area)) throw new Error(`mapa-categorias: ${fonte}.${cat} -> unknown area "${area}"`);
    }
  }
  const order = Object.keys(palavras.areas ?? {});
  const rules = [];
  for (const area of order) {
    if (!AREAS.includes(area)) throw new Error(`palavras-chave: unknown area "${area}"`);
    for (const raw of palavras.areas[area]) {
      const prefix = raw.endsWith("*");
      const term = norm(prefix ? raw.slice(0, -1) : raw);
      if (term) rules.push({ area, needle: prefix ? ` ${term}` : ` ${term} `, weight: term.split(" ").length });
    }
  }

  return function classify(v) {
    const mapped = v.categoria_fonte ? mapa[v.fonte]?.[v.categoria_fonte] : null;
    if (mapped) return mapped;
    const title = ` ${norm(v.titulo)} `, body = ` ${norm(v.resumo)} `;
    const score = new Map();
    for (const r of rules) {
      const s = (title.includes(r.needle) ? 3 * r.weight : 0) + (body.includes(r.needle) ? r.weight : 0);
      if (s) score.set(r.area, (score.get(r.area) ?? 0) + s);
    }
    let best = "Outros", top = 0;
    for (const area of order) if ((score.get(area) ?? 0) > top) { best = area; top = score.get(area); }
    return best;
  };
}
