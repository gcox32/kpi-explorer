import "server-only";
import { cacheLife } from "next/cache";
import type { Company } from "./types";

/**
 * SEC asks automated clients to identify themselves in the User-Agent.
 * Set SEC_USER_AGENT to "<App name> <contact email>" for real use.
 */
const USER_AGENT =
  process.env.SEC_USER_AGENT ?? "KPI-Explorer/0.1 dev@example.com";

export async function secFetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    // Responses can be several MB; the result is cached one level up with "use cache".
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`SEC request failed (${res.status}) for ${url}`);
  }
  return (await res.json()) as T;
}

export const padCik = (cik: string | number) => String(cik).padStart(10, "0");

type TickerFile = Record<string, { cik_str: number; ticker: string; title: string }>;

/** All SEC-registered companies with a ticker (~10k rows). */
export async function getCompanyDirectory(): Promise<Company[]> {
  "use cache";
  cacheLife("days");
  const data = await secFetchJson<TickerFile>(
    "https://www.sec.gov/files/company_tickers.json",
  );
  const seen = new Set<string>();
  const companies: Company[] = [];
  // The file lists one row per ticker; keep the first (primary) ticker per CIK.
  for (const row of Object.values(data)) {
    const cik = padCik(row.cik_str);
    if (seen.has(cik)) continue;
    seen.add(cik);
    companies.push({ cik, ticker: row.ticker.toUpperCase(), name: row.title });
  }
  return companies;
}

export async function findCompanyByTicker(ticker: string): Promise<Company | null> {
  const t = ticker.toUpperCase();
  const all = await getCompanyDirectory();
  return all.find((c) => c.ticker === t) ?? null;
}

export async function searchCompanies(query: string, limit = 10): Promise<Company[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const all = await getCompanyDirectory();
  const scored: { c: Company; score: number }[] = [];
  for (const c of all) {
    const t = c.ticker.toLowerCase();
    const n = c.name.toLowerCase();
    let score = -1;
    if (t === q) score = 100;
    else if (t.startsWith(q)) score = 80 - t.length;
    else if (n.startsWith(q)) score = 60;
    else if (n.includes(` ${q}`)) score = 40;
    if (score >= 0) scored.push({ c, score });
  }
  // company_tickers.json is roughly ordered by market cap, so a stable sort keeps big names first.
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.c);
}

export function filingUrl(cik: string, accession: string): string {
  return `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/`;
}
