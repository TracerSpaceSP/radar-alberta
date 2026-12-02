// Supabase entry for the resume agents. Secret ANTHROPIC_API_KEY is set by the project owner
// (Dashboard > Edge Functions > Secrets); without it the endpoints answer 503 and the site shows the examples.
import postgres from "npm:postgres@3.4.5";
import { handle } from "./core.js";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false, idle_timeout: 20 });
const PER_MINUTE = Number(Deno.env.get("RADAR_PER_MINUTE") ?? 10); // per IP
const PER_DAY = Number(Deno.env.get("RADAR_PER_DAY") ?? 300); // all visitors: caps the Claude bill (~150 analyses)

async function ipHash(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("radar:" + ip));
  return [...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

const deps = {
  apiKey: Deno.env.get("ANTHROPIC_API_KEY"),
  allowedOrigins: Deno.env.get("ALLOWED_ORIGINS") ?? "https://tracerspacesp.github.io,http://localhost:8765",
  loadJobs: (ids: string[]) => sql`
    select id, title, employer, city, wage_min::float8, wage_max::float8, wage_unit, noc, requirements, lmia_status
    from radar.jobs where active and id = any(${ids})`,
  limit: async (req: Request) => {
    const [{ r }] = await sql`select radar.api_take(${await ipHash(req)}, ${PER_MINUTE}, ${PER_DAY}) r`;
    if (r === "ip") return "Muitas análises seguidas. Espere um minuto.";
    if (r === "day") return "O limite diário de análises do site foi atingido. Volte amanhã.";
    return null;
  },
};

Deno.serve((req) => handle(req, deps));
