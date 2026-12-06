/**
 * M1: propose a KPI catalog for a company, for a human to edit and commit.
 *
 *   npm run kpi:catalog -- META
 *
 * Reads the 3 most recent releases plus the oldest one in the window (so metrics
 * that were discontinued or renamed show up), and writes
 *   data/catalog/{ticker}.proposed.json
 * Review it, edit, and save as data/catalog/{ticker}.json. Extraction only ever
 * reads the reviewed file.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Catalog, catalogPath } from "../../src/lib/extraction/catalog";
import { getCompany } from "../../src/lib/extraction/companies";
import { callStructured } from "../../src/lib/extraction/llm";
import { exhibitKey, readManifest } from "../../src/lib/extraction/manifest";
import { filingStore, repoRoot } from "../../src/lib/extraction/store";

try { process.loadEnvFile(`${repoRoot()}/.env.local`); } catch { /* optional */ }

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

async function run() {
  const ticker = (process.argv[2] ?? "").toUpperCase();
  if (!ticker) throw new Error("usage: npm run kpi:catalog -- <TICKER>");
  const company = getCompany(ticker);
  const store = filingStore();
  const manifest = (await readManifest(store, ticker)).filter((e) => !e.form.endsWith("/A"));
  if (!manifest.length) throw new Error(`no releases for ${ticker}: run npm run kpi:fetch -- ${ticker} first`);

  const picks = [...new Set([manifest[0], ...manifest.slice(-3)])];
  const docs: string[] = [];
  for (const e of picks) {
    for (const x of e.exhibits) {
      const md = await store.get(exhibitKey(ticker, x.file, "md"));
      if (md) docs.push(`<document filing_date="${e.filingDate}" quarter_end="${e.fiscalPeriodEnd}" exhibit="${x.type}">\n${md}\n</document>`);
    }
  }

  const user = `Company: ${company.name} (${ticker}), fiscal year ends in month ${company.fiscalYearEndMonth}.
Ticker for the catalog: ${ticker}.

Releases (oldest in our window first, then the most recent three):

${docs.join("\n\n")}`;

  console.log(`${ticker}: proposing catalog from ${picks.length} filings (${docs.length} documents)…`);
  const { data, model, usage } = await callStructured({ schema: Proposal, system: SYSTEM, user, effort: "high" });

  const out = catalogPath(ticker).replace(/\.json$/, ".proposed.json");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ ...data.catalog, _proposal: { model, excluded: data.excluded } }, null, 2) + "\n");

  console.log(`  ${data.catalog.kpis.length} KPIs: ${data.catalog.kpis.map((k) => k.id).join(", ")}`);
  console.log(`  excluded: ${data.excluded.map((x) => x.name).join(", ")}`);
  console.log(`  tokens: in ${usage.input_tokens}, out ${usage.output_tokens}  (${model})`);
  console.log(`  → ${path.relative(repoRoot(), out)}  (review, then save as ${ticker}.json)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
