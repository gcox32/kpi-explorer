/** Load .env and .env.local for scripts (Next.js does this itself for the app). Import first. */
import { repoRoot } from "../../src/lib/extraction/store";

for (const f of [".env.local", ".env"]) {
  try { process.loadEnvFile(`${repoRoot()}/${f}`); } catch { /* optional */ }
}
