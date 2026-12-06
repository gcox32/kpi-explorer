/**
 * Apply db/migrations/*.sql in order, once each.
 *
 *   npm run kpi:migrate
 */
import "./env";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { closeDb, db } from "../../src/lib/extraction/db";
import { repoRoot } from "../../src/lib/extraction/store";

async function run() {
  const sql = db();
  await sql`create schema if not exists kpi`;
  await sql`create table if not exists kpi.schema_migrations (name text primary key, applied_at timestamptz not null default now())`;
  const applied = new Set((await sql<{ name: string }[]>`select name from kpi.schema_migrations`).map((r) => r.name));

  const dir = path.join(repoRoot(), "db", "migrations");
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (applied.has(name)) { console.log(`  ✓ ${name}`); continue; }
    const body = readFileSync(path.join(dir, name), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(body);
      await tx`insert into kpi.schema_migrations (name) values (${name})`;
    });
    console.log(`  + ${name} applied`);
  }
}

run()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(closeDb);
