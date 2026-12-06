/**
 * M0: discover → download → clean earnings releases.
 *
 *   npx tsx scripts/kpi/fetch.ts                 # META UBER ABNB DUOL
 *   npx tsx scripts/kpi/fetch.ts UBER --since 2025-01-01
 *   npx tsx scripts/kpi/fetch.ts --reclean       # rebuild .md from cached .html, no network
 *
 * Writes, per ticker:
 *   data/raw/{ticker}/{accession}.{ex99-N}.html  immutable cache of each EX-99.x exhibit (gitignored)
 *   data/raw/{ticker}/{accession}.{ex99-N}.md    cleaned markdown, tables preserved (committed)
 *   data/raw/{ticker}/manifest.json              one entry per filing (committed)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getCompany, type ExtractionCompany } from "../../src/lib/extraction/companies";
import { htmlToMarkdown } from "../../src/lib/extraction/html-to-markdown";
import {
  exhibitPath,
  lastQuarterEndBefore,
  type ManifestEntry,
  RAW_DIR,
  readManifest,
} from "../../src/lib/extraction/manifest";
import {
  archiveBase,
  isEarningsRelease,
  listFilingDocuments,
  listFilings,
  pickReleaseExhibits,
  secText,
} from "../../src/lib/extraction/sec-filings";

try { process.loadEnvFile(".env.local"); } catch { /* optional */ }

const DEFAULT_TICKERS = ["META", "UBER", "ABNB", "DUOL"];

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
  return { tickers: tickers.length ? tickers : DEFAULT_TICKERS, since, reclean };
}

async function discover(company: ExtractionCompany, since: string, known: Map<string, ManifestEntry>) {
  const filings = (await listFilings(company.cik, since)).filter((f) => isEarningsRelease(f, company));
  const entries: ManifestEntry[] = [];
  for (const f of filings) {
    const cached = known.get(f.accession);
    if (cached) { entries.push(cached); continue; }
    const exhibits = pickReleaseExhibits(await listFilingDocuments(company.cik, f.accession));
    if (!exhibits.length) {
      console.warn(`  ! ${f.accession} (${f.form} ${f.filingDate}): no EX-99 HTML exhibit, skipped`);
      continue;
    }
    entries.push({
      accession: f.accession,
      form: f.form,
      filingDate: f.filingDate,
      reportDate: f.reportDate,
      items: f.items,
      fiscalPeriodEnd: lastQuarterEndBefore(f.filingDate, company.fiscalYearEndMonth),
      filingUrl: archiveBase(company.cik, f.accession),
      exhibits: exhibits.map((d) => ({
        type: d.type,
        name: d.name,
        description: d.description,
        url: d.url,
        file: `${f.accession}.${d.type.toLowerCase().replace(/\./g, "-")}`,
      })),
    });
  }
  return entries;
}

async function run() {
  const { tickers, since, reclean } = parseArgs(process.argv.slice(2));
  for (const ticker of tickers) {
    const company = getCompany(ticker);
    mkdirSync(path.join(RAW_DIR, ticker), { recursive: true });
    const known = new Map(readManifest(ticker).map((e) => [e.accession, e]));

    console.log(`${ticker}: ${reclean ? "recleaning cached releases" : `discovering releases since ${since}`}`);
    const entries = reclean ? [...known.values()] : await discover(company, since, known);

    for (const e of entries) {
      const parts: string[] = [];
      for (const x of e.exhibits) {
        const htmlPath = exhibitPath(ticker, x.file, "html");
        if (!existsSync(htmlPath)) {
          if (reclean) { console.warn(`  ! ${x.file}: not cached`); continue; }
          writeFileSync(htmlPath, await secText(x.url));
        }
        const md = htmlToMarkdown(readFileSync(htmlPath, "utf8"));
        writeFileSync(exhibitPath(ticker, x.file, "md"), md);
        const tables = md.split("\n").filter((l) => /^\| ---/.test(l)).length;
        parts.push(`${x.type} ${(md.length / 1000).toFixed(0)}k/${tables}t`);
      }
      console.log(`  ${e.filingDate} ${e.form.padEnd(5)} ${e.accession}  FQ ${e.fiscalPeriodEnd}  ${parts.join(", ")}`);
    }

    // Merge with anything previously known (a narrower --since must not drop entries).
    const merged = new Map(known);
    for (const e of entries) merged.set(e.accession, e);
    const list = [...merged.values()].sort((a, b) => a.filingDate.localeCompare(b.filingDate));
    writeFileSync(path.join(RAW_DIR, ticker, "manifest.json"), JSON.stringify(list, null, 2) + "\n");
    console.log(`  ${list.length} filings in manifest\n`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
