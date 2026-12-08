/**
 * Discover → download → clean earnings releases.
 *
 *   npm run kpi:fetch                         # every company in the pipeline (except 6-K filers)
 *   npm run kpi:fetch -- GOOGL --since 2025-01-01
 *   npm run kpi:fetch -- --reclean            # re-convert cached HTML (new converter version), no network
 *
 * Raw HTML → object store ("{ticker}/{accession}.{ex-99-n}.html"; data/raw/ locally).
 * Companies, filings, exhibits and cleaned text → Postgres.
 */
import "./env";
import { getCompany, type ExtractionCompany } from "../../src/lib/extraction/companies";
import { closeDb } from "../../src/lib/extraction/db";
import { CONVERTER_VERSION, htmlToMarkdown } from "../../src/lib/extraction/html-to-markdown";
import { lastQuarterEndBefore } from "../../src/lib/extraction/periods";
import { getFilings, listCompanies, saveDocumentText, upsertExhibit, upsertFiling } from "../../src/lib/extraction/repo";
import {
  archiveBase,
  isEarningsRelease,
  listFilingDocuments,
  listFilings,
  pickReleaseExhibits,
  secText,
} from "../../src/lib/extraction/sec-filings";
import { filingStore } from "../../src/lib/extraction/store";

function parseArgs(argv: string[]) {
  const tickers: string[] = [];
  let since = "2024-01-01"; // first release covering Q4 2023
  let reclean = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--since") since = argv[++i];
    else if (a === "--reclean") reclean = true;
    else tickers.push(a.toUpperCase());
  }
  return { tickers, since, reclean };
}

const rawKey = (ticker: string, accession: string, type: string) =>
  `${ticker}/${accession}.${type.toLowerCase().replace(/\./g, "-")}.html`;

/** Record new filings and their exhibits (filings already in the DB are not re-requested). */
async function discover(company: ExtractionCompany, since: string) {
  const known = new Set((await getFilings(company.ticker)).map((f) => f.accession));
  const filings = (await listFilings(company.cik, since)).filter((f) => isEarningsRelease(f, company));
  let added = 0;
  for (const f of filings) {
    if (known.has(f.accession)) continue;
    const exhibits = pickReleaseExhibits(await listFilingDocuments(company.cik, f.accession));
    if (!exhibits.length) {
      console.warn(`  ! ${f.accession} (${f.form} ${f.filingDate}): no EX-99 HTML exhibit, skipped`);
      continue;
    }
    await upsertFiling({
      accession: f.accession,
      ticker: company.ticker,
      form: f.form,
      filingDate: f.filingDate,
      reportDate: f.reportDate || null,
      items: f.items,
      fiscalPeriodEnd: lastQuarterEndBefore(f.filingDate, company.fiscalYearEndMonth),
      filingUrl: archiveBase(company.cik, f.accession),
    });
    for (const d of exhibits) {
      await upsertExhibit({ accession: f.accession, type: d.type, name: d.name, description: d.description, url: d.url, rawKey: null });
    }
    added++;
  }
  return added;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  const { since, reclean } = args;
  // Default: every 8-K filer in the pipeline (6-K releases need checking by hand).
  const tickers = args.tickers.length
    ? args.tickers
    : (await listCompanies()).filter((c) => !c.releaseForms.includes("6-K")).map((c) => c.ticker);
  const store = filingStore();
  for (const ticker of tickers) {
    const company = await getCompany(ticker);
    console.log(`${ticker}: ${reclean ? "re-converting cached releases" : `discovering releases since ${since}`}`);
    if (!reclean) console.log(`  ${await discover(company, since)} new filings`);

    for (const f of await getFilings(ticker)) {
      const parts: string[] = [];
      for (const x of f.exhibits) {
        const key = x.rawKey ?? rawKey(ticker, f.accession, x.type);
        let html = await store.get(key);
        if (html === null) {
          if (reclean) { console.warn(`  ! ${key}: not cached`); continue; }
          html = await secText(x.url);
          await store.put(key, html);
        }
        if (x.rawKey !== key) await upsertExhibit({ ...x, rawKey: key });
        // Skip conversion when the latest text already came from this converter version.
        if (x.text?.converter === CONVERTER_VERSION && !reclean) { parts.push(`${x.type} ✓`); continue; }
        const md = htmlToMarkdown(html);
        const t = await saveDocumentText(x.id, CONVERTER_VERSION, md);
        const tables = md.split("\n").filter((l) => /^\| ---/.test(l)).length;
        parts.push(`${x.type} ${(md.length / 1000).toFixed(0)}k/${tables}t${x.text && x.text.sha256 !== t.sha256 ? " (changed)" : ""}`);
      }
      console.log(`  ${f.filingDate} ${f.form.padEnd(5)} ${f.accession}  FQ ${f.fiscalPeriodEnd}  ${parts.join(", ")}`);
    }
  }
}

run()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(closeDb);
