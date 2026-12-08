# KPI Explorer

Search public companies and chart the **company-specific operating KPIs** they report
(DAU, trips, nights booked, paid subscribers), alongside standard financials.

```bash
npm install
npm run dev        # http://localhost:3000
```

Set `SEC_USER_AGENT="<App name> <contact email>"` in `.env.local`: the SEC asks automated
clients to identify themselves.

## Architecture

```
src/
  app/
    page.tsx                  Home: search + featured tickers
    company/[ticker]/page.tsx Company view: Operating KPIs + Financials (streamed in Suspense)
    api/search/route.ts       Typeahead over the SEC company directory
  components/
    company-search.tsx        Debounced combobox (keyboard navigable)
    kpi-card.tsx              Stat tile + chart (bars for flows, line for levels) + table view
  lib/
    types.ts                  Company, KpiSeries, KpiPoint, provenance
    sec.ts                    SEC fetch helper, company directory/search (cached daily)
    format.ts                 Value/period formatting, YoY delta
    providers/
      types.ts                KpiProvider interface
      index.ts                Registry: runs providers in parallel, merges by series id
      sec-financials.ts       LIVE: revenue, net income, shares outstanding from SEC XBRL
      filings.ts              Operating KPIs extracted from earnings releases (pipeline companies)
```

To add a data source, implement `KpiProvider` (`covers()` + `getSeries()`) and add it
to the `PROVIDERS` list in `providers/index.ts`. Earlier providers win when two
providers return the same series id. Every series carries `provenance`, and each point
can link to its source document.

## Pipeline companies

The companies whose earnings releases are extracted live in Postgres (`kpi.companies`):

```bash
npm run kpi:company -- list
npm run kpi:company -- add NFLX            # CIK, name, fiscal year end, filer type from EDGAR
npm run kpi:fetch -- NFLX                  # discover + download + clean releases
npm run kpi:catalog -- propose NFLX        # draft KPI catalog → review → activate
npm run kpi:company -- remove NFLX --yes
```

## Data sources: findings

### SEC XBRL does not carry operating KPIs

- `data.sec.gov/api/xbrl/companyfacts` returns only standard taxonomies
  (us-gaap / ifrs-full / dei / srt / ecd). Company extension tags (`meta:`, `uber:`)
  are excluded.
- Even the raw filing instances (`*_htm.xml`) don't tag operating KPIs. The Q3 2026
  10-Qs for META, NFLX, ABNB, and UBER had 20–63 custom tags each, and every one was an
  accounting item. DAP, trips, and nights booked appear only as untagged MD&A prose and
  in earnings press releases.
- Foreign filers (20-F, e.g. Spotify) tag annual figures only. Their quarterlies come
  on 6-K with no XBRL.

SEC XBRL is good for financials, which is what `sec-financials.ts` uses it for.

### Options for operating KPIs

| Option | Coverage / notes | Cost |
|---|---|---|
| **Build: extract from filings** (8-K Ex-99.1 press releases, 10-Q MD&A, 6-K) with an LLM into a per-company KPI schema, with human review | Any SEC filer. Full control and source links per point. Needs a KPI catalog per company, plus handling for restatements and definition changes | Compute + review time |
| [Financial Datasets](https://docs.financialdatasets.ai/api/kpi/metrics) KPI endpoint | Operating KPIs from earnings releases, 600+ US tickers, 3+ yrs of history | Paid plan |
| [Intrinio](https://data.intrinio.com/documentation/web_api/get_filing_kpis_v2) filing KPIs / operational segments | Per-filing KPI rows, company-wide and by segment | Paid |
| [Daloopa](https://daloopa.com/products/api) | Analyst-verified, source-linked data from filings, transcripts, and decks. Strong on depth | Enterprise |
| [Fiscal.ai](https://docs.fiscal.ai/) | Fundamentals + "KPIs" API | Paid |
| [FMP](https://site.financialmodelingprep.com/developer/docs/stable/revenue-product-segmentation) | Revenue by product/geography segments only; no operating KPIs | Cheap |

Suggested next step: trial **Financial Datasets** or **Intrinio** to check DAU and
subscriber coverage for the sample tickers. In parallel, prototype the **filing
extraction** pipeline for one company (e.g. Meta DAP from 10-Qs). The two paths
complement each other: a vendor gives breadth fast, and extraction fills gaps and can
be checked against the source.
