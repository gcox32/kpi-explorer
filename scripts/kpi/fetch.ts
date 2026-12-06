/**
 * M0: discover → download → clean earnings releases.
 *
 *   npm run kpi:fetch                         # META UBER ABNB DUOL
 *   npm run kpi:fetch -- UBER --since 2025-01-01
 *   npm run kpi:fetch -- --reclean            # rebuild .md from cached .html, no network
 *
 * Writes to the filing store (data/raw/ locally, gitignored), per ticker:
 *   {ticker}/{accession}.{ex-99-N}.html  as fetched from EDGAR (immutable)
 *   {ticker}/{accession}.{ex-99-N}.md    cleaned markdown, tables preserved
 *   {ticker}/manifest.json               one entry per filing
 */
import { getCompany, type ExtractionCompany } from "../../src/lib/extraction/companies";
import { CONVERTER_VERSION, htmlToMarkdown } from "../../src/lib/extraction/html-to-markdown";
import {
  exhibitKey,
  lastQuarterEndBefore,
  type ManifestEntry,
  readManifest,
  sha256,
  writeManifest,
} from "../../src/lib/extraction/manifest";
import {
  archiveBase,
  isEarningsRelease,
  listFilingDocuments,
  listFilings,
  pickReleaseExhibits,
  secText,
} from "../../src/lib/extraction/sec-filings";
import { filingStore, repoRoot } from "../../src/lib/extraction/store";

try { process.loadEnvFile(`${repoRoot()}/.env.local`); } catch { /* optional */ }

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
  const store = filingStore();
  for (const ticker of tickers) {
    const company = getCompany(ticker);
    const known = new Map((await readManifest(store, ticker)).map((e) => [e.accession, e]));

    console.log(`${ticker}: ${reclean ? "recleaning cached releases" : `discovering releases since ${since}`}`);
    const entries = reclean ? [...known.values()] : await discover(company, since, known);

    for (const e of entries) {
      const parts: string[] = [];
      for (const x of e.exhibits) {
        const htmlKey = exhibitKey(ticker, x.file, "html");
        let html = await store.get(htmlKey);
        if (html === null) {
          if (reclean) { console.warn(`  ! ${x.file}: not cached`); continue; }
          html = await secText(x.url);
          await store.put(htmlKey, html);
        }
        const md = htmlToMarkdown(html);
        await store.put(exhibitKey(ticker, x.file, "md"), md);
        x.converter = CONVERTER_VERSION;
        x.textSha256 = sha256(md);
        const tables = md.split("\n").filter((l) => /^\| ---/.test(l)).length;
        parts.push(`${x.type} ${(md.length / 1000).toFixed(0)}k/${tables}t`);
      }
      console.log(`  ${e.filingDate} ${e.form.padEnd(5)} ${e.accession}  FQ ${e.fiscalPeriodEnd}  ${parts.join(", ")}`);
    }

    // Merge with anything previously known (a narrower --since must not drop entries).
    const merged = new Map(known);
    for (const e of entries) merged.set(e.accession, e);
    await writeManifest(store, ticker, [...merged.values()]);
    console.log(`  ${merged.size} filings in manifest\n`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
