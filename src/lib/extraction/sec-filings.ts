/**
 * SEC EDGAR discovery for earnings releases. Plain fetch, no Next.js imports,
 * so it runs both from scripts (tsx) and from the app.
 *
 * SEC fair-access rules: ≤ 10 requests/second and a descriptive User-Agent.
 */
import type { ExtractionCompany } from "./companies";

const USER_AGENT = () => process.env.SEC_USER_AGENT ?? "KPI-Explorer/0.1 dev@example.com";
const MIN_INTERVAL_MS = 150; // ~6.7 req/s, comfortably under the limit

let lastRequest = 0;

async function throttle() {
  const wait = lastRequest + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastRequest = Date.now();
}

export async function secFetch(url: string, attempt = 1): Promise<Response> {
  await throttle();
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT() } });
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    return secFetch(url, attempt + 1);
  }
  if (!res.ok) throw new Error(`SEC request failed (${res.status}) for ${url}`);
  return res;
}

export const secText = async (url: string) => (await secFetch(url)).text();
export const secJson = async <T>(url: string) => (await (await secFetch(url)).json()) as T;

// ---------------------------------------------------------------------------
// Company lookup

/**
 * Build a pipeline company from EDGAR: CIK from the ticker directory; name, fiscal
 * year end and filer type from the submissions file. Companies that file 20-F/6-K
 * and no 10-K/10-Q are foreign filers whose quarterly results come on 6-K.
 */
export async function lookupCompany(ticker: string, opts: { fiscalYearEndMonth?: number } = {}): Promise<ExtractionCompany> {
  const t = ticker.toUpperCase();
  const dir = await secJson<Record<string, { cik_str: number; ticker: string; title: string }>>(
    "https://www.sec.gov/files/company_tickers.json",
  );
  const row = Object.values(dir).find((r) => r.ticker.toUpperCase() === t);
  if (!row) throw new Error(`${t}: no such ticker in the SEC company directory`);
  const cik = String(row.cik_str).padStart(10, "0");

  const sub = await secJson<Submissions & { name: string; fiscalYearEnd: string | null }>(
    `https://data.sec.gov/submissions/CIK${cik}.json`,
  );
  const forms = new Set(sub.filings.recent.form);
  const foreign = !forms.has("10-K") && !forms.has("10-Q") && (forms.has("20-F") || forms.has("6-K"));
  const fyeMonth = opts.fiscalYearEndMonth ?? Number(sub.fiscalYearEnd?.slice(0, 2));
  if (!(fyeMonth >= 1 && fyeMonth <= 12)) throw new Error(`${t}: EDGAR has no fiscal year end; pass --fye <month>`);

  return {
    ticker: t,
    cik,
    name: sub.name || row.title,
    releaseForms: foreign ? ["6-K"] : ["8-K", "8-K/A"],
    fiscalYearEndMonth: fyeMonth,
  };
}

// ---------------------------------------------------------------------------
// Submissions

interface FilingColumns {
  accessionNumber: string[];
  filingDate: string[];
  reportDate: string[];
  form: string[];
  items: string[];
  primaryDocument: string[];
}

interface Submissions {
  filings: {
    recent: FilingColumns;
    files: { name: string; filingFrom: string; filingTo: string }[];
  };
}

export interface FilingRef {
  accession: string; // 0001543151-26-000039
  form: string;
  filingDate: string;
  reportDate: string;
  items: string[];
  primaryDocument: string;
}

function rows(cols: FilingColumns): FilingRef[] {
  return cols.accessionNumber.map((accession, i) => ({
    accession,
    form: cols.form[i],
    filingDate: cols.filingDate[i],
    reportDate: cols.reportDate[i],
    items: (cols.items[i] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    primaryDocument: cols.primaryDocument[i],
  }));
}

/** All filings on or after `since` (ISO date), paging into older submission files as needed. */
export async function listFilings(cik: string, since: string): Promise<FilingRef[]> {
  const sub = await secJson<Submissions>(`https://data.sec.gov/submissions/CIK${cik}.json`);
  const out = rows(sub.filings.recent);
  for (const f of sub.filings.files) {
    if (f.filingTo < since) continue;
    out.push(...rows(await secJson<FilingColumns>(`https://data.sec.gov/submissions/${f.name}`)));
  }
  return out.filter((f) => f.filingDate >= since).sort((a, b) => a.filingDate.localeCompare(b.filingDate));
}

/** Earnings releases: 8-K Item 2.02 for domestic filers, any 6-K for foreign filers (filtered later by content). */
export function isEarningsRelease(f: FilingRef, company: ExtractionCompany): boolean {
  if (!company.releaseForms.includes(f.form as ExtractionCompany["releaseForms"][number])) return false;
  if (f.form.startsWith("8-K")) return f.items.includes("2.02");
  return true;
}

// ---------------------------------------------------------------------------
// Filing index → exhibits

export interface FilingDocument {
  seq: string;
  description: string;
  type: string; // e.g. "EX-99.1"
  name: string;
  url: string;
}

export const archiveBase = (cik: string, accession: string) =>
  `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accession.replace(/-/g, "")}/`;

const decode = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** Documents listed in the filing's "Document Format Files" table (index.json lacks exhibit types). */
export async function listFilingDocuments(cik: string, accession: string): Promise<FilingDocument[]> {
  const base = archiveBase(cik, accession);
  const html = await secText(`${base}${accession}-index.html`);
  const table = html.match(/<table class="tableFile" summary="Document Format Files">([\s\S]*?)<\/table>/)?.[1] ?? "";
  const docs: FilingDocument[] = [];
  for (const tr of table.match(/<tr[^>]*>[\s\S]*?<\/tr>/g) ?? []) {
    const tds = tr.match(/<td[^>]*>[\s\S]*?<\/td>/g);
    if (!tds || tds.length < 4) continue;
    const href = tds[2].match(/href="([^"]+)"/)?.[1];
    if (!href) continue;
    const name = href.split("/").pop()!;
    docs.push({ seq: decode(tds[0]), description: decode(tds[1]), type: decode(tds[3]), name, url: base + name });
  }
  return docs;
}

/**
 * Release exhibits: every EX-99.x HTML document, in exhibit order.
 * Some companies split the release (EX-99.1 press release + EX-99.2 shareholder
 * letter, e.g. Duolingo, where the KPIs are only in the letter), so keep them all.
 */
export function pickReleaseExhibits(docs: FilingDocument[]): FilingDocument[] {
  const num = (t: string) => Number(t.match(/^EX-99(?:\.(\d+))?$/)?.[1] ?? 0);
  return docs
    .filter((d) => /\.html?$/i.test(d.name) && /^EX-99(\.\d+)?$/.test(d.type))
    .sort((a, b) => num(a.type) - num(b.type));
}
