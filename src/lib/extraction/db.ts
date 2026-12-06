/**
 * Postgres (Supabase) client for the pipeline. Tables live in the `kpi` schema.
 *
 * Connection: DATABASE_URL if set, else POSTGRES_URL_NON_POOLING (Supabase session
 * pooler, port 5432), else POSTGRES_URL (transaction pooler, port 6543). Prepared
 * statements are off so the transaction pooler works too.
 */
import postgres from "postgres";

let sql: postgres.Sql | undefined;

function connectionString(): string {
  const raw = process.env.DATABASE_URL ?? process.env.POSTGRES_URL_NON_POOLING ?? process.env.POSTGRES_URL;
  if (!raw) throw new Error("No database URL: set DATABASE_URL or the Supabase POSTGRES_URL* variables in .env");
  const url = new URL(raw);
  // Vercel/Supabase add params meant for other clients; Postgres would reject them as runtime settings.
  for (const p of ["supa", "pgbouncer", "connection_limit"]) url.searchParams.delete(p);
  return url.toString();
}

export function db(): postgres.Sql {
  return (sql ??= postgres(connectionString(), {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connection: { search_path: "kpi" },
    onnotice: () => {},
    types: {
      // Return DATE columns as "YYYY-MM-DD" strings, not JS Dates (no timezone surprises).
      date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
    },
  }));
}

export async function closeDb() {
  await sql?.end({ timeout: 5 });
  sql = undefined;
}
