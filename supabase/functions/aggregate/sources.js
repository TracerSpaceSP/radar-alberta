// Which sources run: Adzuna and Jooble only when their keys exist, plus every company in config/empresas.json.
import { adzuna } from "./adapters/adzuna.js";
import { jooble } from "./adapters/jooble.js";
import { empresas } from "./adapters/empresas.js";

/** env: a getter (name) => value. */
export function buildSources(env, empresasConfig) {
  const num = (name, dflt) => { const n = Number(env(name)); return Number.isFinite(n) && n > 0 ? n : dflt; };
  const out = [];
  if (env("ADZUNA_APP_ID") && env("ADZUNA_APP_KEY")) {
    out.push({ ...adzuna({ appId: env("ADZUNA_APP_ID"), appKey: env("ADZUNA_APP_KEY"), maxPages: num("ADZUNA_PAGES_PER_RUN", 15) }),
      monthlyCalls: num("ADZUNA_MONTHLY_CALLS", 2000) });
  }
  if (env("JOOBLE_API_KEY")) {
    out.push({ ...jooble({ apiKey: env("JOOBLE_API_KEY"), maxPages: num("JOOBLE_PAGES_PER_RUN", 5) }),
      monthlyCalls: num("JOOBLE_MONTHLY_CALLS", 1000) });
  }
  return [...out, ...empresas(empresasConfig)];
}
