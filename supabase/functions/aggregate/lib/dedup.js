// Dedup: one row per key (normalized title | company | city). The newest posting is shown; the other sources'
// links go to fontes_extras so the card can say "também em Jooble".
import { dedupKey } from "./normalize.js";

const addExtra = (list, fonte, link, shownLink) => {
  if (!link || link === shownLink || list.some((x) => x.link === link)) return list;
  return [...list, { fonte, link }];
};

/** Merge two versions of the same job (same key). `a` may be the stored row. */
export function mergeTwo(a, b) {
  if (a.id === b.id) { // same posting seen again: take the fresh fields, keep what we learned
    return { ...b, fontes_extras: [...a.fontes_extras, ...b.fontes_extras].reduce((l, x) => addExtra(l, x.fonte, x.link, b.link), []) };
  }
  const [keep, drop] = new Date(b.publicada_em) > new Date(a.publicada_em) ? [b, a] : [a, b];
  let extras = [];
  for (const x of [...keep.fontes_extras, { fonte: drop.fonte, link: drop.link }, ...drop.fontes_extras]) {
    extras = addExtra(extras, x.fonte, x.link, keep.link);
  }
  return { ...keep, fontes_extras: extras };
}

/** Collapse a batch to one Vaga per key; returns Map key -> vaga (with .chave set). */
export function dedupBatch(vagas) {
  const out = new Map();
  for (const v of vagas) {
    const chave = dedupKey(v);
    const cur = out.get(chave);
    out.set(chave, cur ? mergeTwo(cur, { ...v, chave }) : { ...v, chave });
  }
  return out;
}

/** Merge the batch with rows already stored under the same keys. */
export function mergeWithStored(batch, stored) {
  const byKey = new Map(stored.map((r) => [r.chave, r]));
  return [...batch.values()].map((v) => {
    const old = byKey.get(v.chave);
    if (!old) return { ...v, _novo: true };
    const oldVaga = { ...old, publicada_em: new Date(old.publicada_em).toISOString(), fontes_extras: old.fontes_extras ?? [] };
    return { ...mergeTwo(oldVaga, v), chave: v.chave, _novo: false };
  });
}
