/**
 * Companies in the pipeline (Postgres, kpi.companies).
 *
 *   npm run kpi:company -- list
 *   npm run kpi:company -- add NFLX              # CIK, name, fiscal year end and filer type from EDGAR
 *   npm run kpi:company -- add WMT --fye 1       # override the fiscal year-end month
 *   npm run kpi:company -- remove NFLX --yes     # deletes its filings, catalogs, extractions and reviews
 *
 * The app reads the published company list through a cache with an hourly lifetime,
 * so a company added here shows on the home page and in search within the hour.
 */
import "./env";
import { closeDb, db } from "../../src/lib/extraction/db";
import { deleteCompany, findCompany, listCompanies, upsertCompany } from "../../src/lib/extraction/repo";
import { lookupCompany } from "../../src/lib/extraction/sec-filings";

async function list() {
  const companies = await listCompanies();
  if (!companies.length) return console.log("no companies: npm run kpi:company -- add <TICKER>");
  const stats = new Map(
    (await db()<{ ticker: string; filings: number; catalog: number | null; observations: number }[]>`
      select c.ticker,
        (select count(*)::int from filings f where f.ticker = c.ticker) as filings,
        (select version from catalogs k where k.ticker = c.ticker and k.status = 'active') as catalog,
        (select count(*)::int from observations o where o.ticker = c.ticker) as observations
      from companies c`).map((r) => [r.ticker, r]),
  );
  for (const c of companies) {
    const s = stats.get(c.ticker)!;
    console.log(
      `${c.ticker.padEnd(6)} ${c.cik}  FYE ${String(c.fiscalYearEndMonth).padStart(2)}  ${c.releaseForms[0].padEnd(3)}  ` +
        `${String(s.filings).padStart(3)} filings  catalog ${s.catalog ? `v${s.catalog}` : "—"}  ${s.observations} obs  ${c.name}`,
    );
  }
}

async function add(ticker: string, fye?: number) {
  const existing = await findCompany(ticker);
  const company = await lookupCompany(ticker, { fiscalYearEndMonth: fye });
  if (existing && existing.cik !== company.cik) {
    throw new Error(`${ticker} is in the pipeline with CIK ${existing.cik}, but EDGAR now maps it to ${company.cik}. Remove it first.`);
  }
  await upsertCompany(company);
  console.log(`${existing ? "updated" : "added"} ${company.ticker}: ${company.name} (CIK ${company.cik}), FYE month ${company.fiscalYearEndMonth}, releases on ${company.releaseForms.join("/")}`);
  if (company.releaseForms.includes("6-K")) console.log("  note: foreign filer; 6-K releases are not fetched by default and need checking by hand");
  if (!existing) {
    console.log(`  next: npm run kpi:fetch -- ${company.ticker}`);
    console.log(`        npm run kpi:catalog -- propose ${company.ticker}`);
  }
}

async function remove(ticker: string, yes: boolean) {
  if (!(await findCompany(ticker))) return console.log(`${ticker}: not in the pipeline`);
  if (!yes) throw new Error(`this deletes ${ticker}'s filings, catalogs, extractions and reviews: re-run with --yes`);
  await deleteCompany(ticker);
  console.log(`${ticker}: removed (cached HTML under data/raw/${ticker}/ and any data/catalog or data/eval files are untouched)`);
}

async function run() {
  const args = process.argv.slice(2);
  const [cmd, rawTicker] = args.filter((a) => !a.startsWith("--") && !/^\d+$/.test(a));
  const ticker = (rawTicker ?? "").toUpperCase();
  const fyeAt = args.indexOf("--fye");
  const fye = fyeAt >= 0 ? Number(args[fyeAt + 1]) : undefined;
  if (fye !== undefined && !(fye >= 1 && fye <= 12)) throw new Error("--fye takes a month, 1–12");

  if (cmd === "list") return list();
  if (cmd === "add" && ticker) return add(ticker, fye);
  if (cmd === "remove" && ticker) return remove(ticker, args.includes("--yes"));
  throw new Error("usage: npm run kpi:company -- <list | add TICKER [--fye MONTH] | remove TICKER --yes>");
}

run()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(closeDb);
