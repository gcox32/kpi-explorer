/**
 * KPI catalogs (versioned in Postgres; one active version per company).
 *
 *   npm run kpi:catalog -- propose GOOGL         # model proposes → saved as status 'proposed',
 *                                                #   and written to data/catalog/GOOGL.proposed.json for editing
 *   npm run kpi:catalog -- activate GOOGL        # data/catalog/GOOGL.json → new active version
 *   npm run kpi:catalog -- activate GOOGL path/to/file.json
 *   npm run kpi:catalog -- show GOOGL            # print the active version
 *
 * Until the backend has a catalog editor, the JSON file is the editing surface and
 * `activate` publishes it. Activating a new version makes existing extractions stale.
 */
import "./env";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Catalog, catalogPath } from "../../src/lib/extraction/catalog";
import { getCompany } from "../../src/lib/extraction/companies";
import { closeDb } from "../../src/lib/extraction/db";
import { callStructured } from "../../src/lib/extraction/llm";
import { getActiveCatalog, getDocumentText, getFilings, saveCatalog } from "../../src/lib/extraction/repo";
import { repoRoot } from "../../src/lib/extraction/store";

const Proposal = z.object({
  catalog: Catalog,
  excluded: z
    .array(z.object({ name: z.string(), reason: z.string() }))
    .describe("Metrics seen but deliberately left out (standard GAAP financials, guidance, one-offs)"),
});

const SYSTEM = `You build KPI catalogs from company earnings releases filed with the SEC.

A catalog lists the company-specific OPERATING KPIs the company reports every quarter:
users/people (DAU, MAU, DAP), engagement, volumes (trips, nights booked, orders),
subscribers, bookings/GMV-style volumes, unit prices (ARPU, ADR, price per ad), headcount,
and YoY growth rates the company reports without an absolute value (e.g. "ad impressions
increased 10% year-over-year"): those are KPIs with unit "percent".

Exclude standard GAAP / non-GAAP financial statement lines (revenue, net income, EPS,
operating income, cash flow, capex, debt, adjusted EBITDA, margins) and guidance/outlook:
they come from XBRL elsewhere. Gross bookings / GBV style platform volumes ARE operating KPIs.

Rules:
- One entry per distinct metric definition. If a metric was renamed or redefined, make a
  separate entry and set valid_from / valid_to (ISO quarter-end dates) on each.
- If a metric appears only in older releases, it was discontinued: set valid_to to the
  last quarter it was reported.
- Segments: when the release reports a total plus breakdowns (e.g. Mobility / Delivery),
  model them as "segments" on one entry, not separate entries.
- aliases: copy the exact phrases the releases use, including older names.
- basis: say precisely what period the number covers ("average for the last month of the
  quarter", "as of quarter end", "total for the quarter", "YoY % change for the quarter").
  Read the actual wording; companies differ.
- Values like "3.64 billion" are reported in base units: unit "count", not "billions".
- Quarterly only. Q4 releases also give full-year figures; the catalog is about quarterly.`;

async function propose(ticker: string) {
  const company = await getCompany(ticker);
  const filings = (await getFilings(ticker)).filter((f) => !f.form.endsWith("/A"));
  if (!filings.length) throw new Error(`no releases for ${ticker}: run npm run kpi:fetch -- ${ticker} first`);

  // Oldest in the window (catches discontinued metrics) + the three most recent.
  const picks = [...new Set([filings[0], ...filings.slice(-3)])];
  const docs: string[] = [];
  for (const f of picks) {
    for (const x of f.exhibits) {
      if (!x.text) continue;
      docs.push(`<document filing_date="${f.filingDate}" quarter_end="${f.fiscalPeriodEnd}" exhibit="${x.type}">\n${await getDocumentText(x.text.id)}\n</document>`);
    }
  }
  const user = `Company: ${company.name} (${ticker}), fiscal year ends in month ${company.fiscalYearEndMonth}.
Ticker for the catalog: ${ticker}.

Releases (oldest in our window first, then the most recent three):

${docs.join("\n\n")}`;

  console.log(`${ticker}: proposing catalog from ${picks.length} filings (${docs.length} documents)…`);
  const { data, model, usage } = await callStructured({ schema: Proposal, system: SYSTEM, user, effort: "high" });
  const version = await saveCatalog(ticker, data.catalog.kpis, "proposed", `model:${model}`, { excluded: data.excluded });

  const out = catalogPath(ticker).replace(/\.json$/, ".proposed.json");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ ticker, kpis: data.catalog.kpis }, null, 2) + "\n");

  console.log(`  v${version} (proposed): ${data.catalog.kpis.map((k) => k.id).join(", ")}`);
  console.log(`  excluded: ${data.excluded.map((x) => x.name).join(", ")}`);
  console.log(`  tokens: in ${usage.input_tokens}, out ${usage.output_tokens}  (${model})`);
  console.log(`  → ${path.relative(repoRoot(), out)}: review, save as ${ticker}.json, then: npm run kpi:catalog -- activate ${ticker}`);
}

async function activate(ticker: string, file?: string) {
  const p = file ? path.resolve(file) : catalogPath(ticker);
  const catalog = Catalog.parse(JSON.parse(readFileSync(p, "utf8")));
  if (catalog.ticker !== ticker) throw new Error(`${p} is for ${catalog.ticker}, not ${ticker}`);
  const current = await getActiveCatalog(ticker);
  if (current && JSON.stringify(current.kpis) === JSON.stringify(catalog.kpis)) {
    console.log(`${ticker}: v${current.version} is already active with identical KPIs; nothing to do`);
    return;
  }
  const version = await saveCatalog(ticker, catalog.kpis, "active", `file:${path.relative(repoRoot(), p)}`);
  console.log(`${ticker}: v${version} active (${catalog.kpis.length} KPIs)${current ? `, v${current.version} superseded: extractions are now stale` : ""}`);
}

async function show(ticker: string) {
  const c = await getActiveCatalog(ticker);
  if (!c) return console.log(`${ticker}: no active catalog`);
  console.log(`${ticker} v${c.version} (${c.source}, ${c.createdAt})`);
  for (const k of c.kpis) console.log(`  ${k.id.padEnd(26)} ${k.unit.padEnd(8)} ${k.basis}`);
}

async function run() {
  const [cmd, rawTicker, file] = process.argv.slice(2);
  const ticker = (rawTicker ?? "").toUpperCase();
  if (!ticker || !["propose", "activate", "show"].includes(cmd)) {
    throw new Error("usage: npm run kpi:catalog -- <propose|activate|show> <TICKER> [file]");
  }
  await getCompany(ticker); // fails with a hint if the company is not in the pipeline
  if (cmd === "propose") await propose(ticker);
  else if (cmd === "activate") await activate(ticker, file);
  else await show(ticker);
}

run()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(closeDb);
