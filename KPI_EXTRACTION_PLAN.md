# Plan: Prototype an LLM-based KPI deriver

**Goal:** Produce trustworthy quarterly time series of company-specific operating KPIs
(DAU, trips, nights booked, paid subscribers) from SEC filings using Claude. Every value
must trace to a verbatim quote in a source document. The output plugs into the app as a
`KpiProvider` and replaces `sample.ts` one company at a time.

**Why build it ourselves:** SEC XBRL doesn't tag these metrics (see README → Data
sources). They exist only as prose and tables in earnings releases and MD&A. Vendors
exist, but extraction gives us any-company coverage, per-point source links, and
control over definitions.

---

## 1. Prototype scope

| | |
|---|---|
| Companies | META, UBER, ABNB, DUOL (US filers, 8-K earnings releases). SPOT (6-K, foreign filer) as a stretch goal. |
| History | 12 quarters (Q4 2023 → Q3 2026) |
| KPIs | 2–4 per company: the ones already in `sample.ts` |
| Success bar | ≥ 98% of auto-accepted points exactly match hand-labelled ground truth; 0 auto-accepted points without a verified quote |
| Out of scope (for now) | Non-SEC sources (IR decks, transcripts), real-time ingestion, a database |

---

## 2. Source documents

1. **Primary: earnings press release.** 8-K with Item 2.02, exhibit EX-99.1 (sometimes a
   "shareholder letter"). KPIs appear in a highlights table, almost always with the
   **prior-year comparative**. Each release therefore yields two points per KPI, which
   gives us a free cross-check (see §5).
2. **Secondary: 10-Q / 10-K MD&A.** Has the same KPIs plus definitions. Use it for
   catalog discovery and to verify definitions; we don't need to extract from it in v1.
3. **Foreign filers: 6-K exhibits.** Same approach, different form type.

Discovery path, all free SEC endpoints:
- `data.sec.gov/submissions/CIK##########.json`: filter `form == "8-K"` and
  `items` contains `2.02`.
- `www.sec.gov/Archives/edgar/data/{cik}/{accn}/index.json`: pick the EX-99.1 document.
- Rate limit: SEC allows ≤ 10 req/s and requires a descriptive `User-Agent` (the existing
  `SEC_USER_AGENT`).

---

## 3. Pipeline

```
discover ──► fetch & clean ──► (once per company) catalog ──► extract ──► validate ──► store ──► provider
                                       ▲  human review                        │
                                       └──────────── flagged points ◄─────────┘
```

### 3.1 Fetch & clean (`scripts/kpi/fetch.ts`)
- Download each EX-99.1 into `data/raw/{ticker}/{accession}.html` as an immutable cache.
  Re-runs never re-hit the SEC.
- Convert the HTML to **markdown with tables preserved** (KPIs live in tables; flattening
  tables to text is the #1 way to lose column/period alignment). Save it as `.md`
  next to the raw file. Validation (§3.4) runs against this cleaned text.

### 3.2 KPI catalog (`scripts/kpi/catalog.ts`, then human review)
A per-company contract, `data/catalog/{ticker}.json`:
```jsonc
{
  "ticker": "UBER",
  "kpis": [{
    "id": "trips",
    "name": "Trips",
    "definition": "Completed Mobility rides and Delivery orders in the quarter",
    "unit": "count", "kind": "flow",
    "aliases": ["Trips", "trips"],
    "segments": ["total", "mobility", "delivery"],   // optional breakdowns
    "valid_from": null, "valid_to": null,             // definition changes / discontinued
    "notes": "Reported in millions in the highlights table"
  }]
}
```
- Claude reads the 2–3 most recent releases and proposes a catalog. A human edits it and
  commits it.
- **Why a catalog first:** without one, the model names the same metric slightly
  differently each quarter and the series fragments. The catalog makes extraction a
  closed-set task, which is much more reliable.
- Definition changes become new catalog entries with `valid_from`/`valid_to`; they are
  never silently merged. (Example: Meta moved from per-app DAU/MAU to Family DAP.)

### 3.3 Extract (`scripts/kpi/extract.ts`)
One request per document, using **structured outputs** (`output_config.format` via the
SDK's `messages.parse()` with a Zod schema), so every response is schema-valid JSON:

```ts
const Extraction = z.object({
  observations: z.array(z.object({
    kpi_id: z.string(),                 // must be a catalog id
    segment: z.string().nullable(),
    period_end: z.string(),             // ISO date the value refers to
    period_label: z.string(),           // as written, e.g. "Q3 2025"
    value_as_written: z.string(),       // e.g. "3.54 billion", "$49,743"
    scale: z.enum(["units", "thousands", "millions", "billions"]),
    value: z.number(),                  // normalized to base units
    approximate: z.boolean(),           // "more than", "~", "approximately"
    quote: z.string(),                  // verbatim span or table row from the document
  })),
  not_found: z.array(z.string()),       // catalog ids absent from this document
  other_kpis_seen: z.array(z.string()), // names of metrics not in the catalog → catalog growth
});
```

The prompt includes the catalog (definitions + aliases), the company's fiscal calendar,
and these instructions: extract both current and comparative periods; copy quotes exactly;
use `not_found` rather than guessing.

- **Model:** `claude-opus-5-5` (Claude Opus 5.5, $4 / $20 per MTok), adaptive thinking,
  `effort: "medium"` to start. Once the eval harness (§4) exists, run the same set at
  `low` effort and on `claude-sonnet-5-5` / `claude-haiku-5-5`. Switch only if accuracy
  holds; that's a cost call for later.
- **Prompt caching:** system prompt + catalog are stable per company, so put them first
  with `cache_control` and the document last. Check `usage.cache_read_input_tokens`.
- **Batch API** for backfills: 50% cheaper and asynchronous. Results are keyed by
  `custom_id` = accession number.
- **Note:** the API's built-in Citations feature can't be combined with structured
  outputs, so quote verification happens in our own code (§3.4). That's preferable anyway
  because it's deterministic.

### 3.4 Validate (`scripts/kpi/validate.ts`, deterministic code, no LLM)
Each observation gets a status: `verified`, `needs_review`, or `rejected`.

| Check | Rule | On fail |
|---|---|---|
| Quote exists | `quote` found in the cleaned doc (after whitespace / Unicode normalization) | reject |
| Number in quote | `value_as_written` appears inside `quote` | reject |
| Scale math | parse(`value_as_written`) × scale ≈ `value` | reject |
| Catalog | `kpi_id` and `segment` exist and the period falls inside `valid_from`/`valid_to` | reject |
| Period sanity | `period_end` is a plausible quarter end for the company's fiscal calendar and ≤ filing date | review |
| Cross-document agreement | the same KPI+period extracted from two releases (current vs. prior-year comparative) agree within rounding | review (possible restatement) |
| Trend outlier | QoQ change > N× the series' typical change | review |
| Approximate | `approximate == true` | review |

### 3.5 Store
`data/kpis/{ticker}.json`, committed to the repo for the prototype. One record per point:
`kpi_id, segment, period_end, value, status, source {accession, url, quote}, model,
extracted_at`. When two sources cover the same period, the most recent filing wins;
superseded values are kept in a `history` array so restatements stay visible.

### 3.6 Provider (`src/lib/providers/filings.ts`)
Reads `data/kpis/*.json` and emits `KpiSeries` with `isSample: false`. Each point's
source links to the filing, and the table view shows the quote on hover. Register it
**ahead of** `sampleProvider`; the existing id-based merge then replaces sample series
automatically. Show `needs_review` points with a subtle marker and exclude `rejected`
ones.

### 3.7 Review (stretch)
A `/review` page listing `needs_review` points: quote, source link, approve/correct.
Approved points are written back to the JSON. Until this page exists, review by editing
the JSON directly.

---

## 4. Evaluation, built before tuning anything

- **Ground truth:** hand-label META and UBER for all 12 quarters, about 100 points, from
  the press releases → `data/eval/{ticker}.json`.
- **Metrics:** exact-match accuracy of `value` (after normalization), recall (catalog
  KPIs found when present), false-positive rate, and the share of points that auto-verify.
- `scripts/kpi/eval.ts` runs extract + validate on the eval set and prints a scorecard.
  Every prompt, model, or effort change gets re-scored here before it's adopted.

---

## 5. Known hard cases (plan for them, don't discover them)

- **Fiscal calendars:** labels like "Q1 FY26" ≠ calendar Q1. Store `period_end` dates,
  never labels, as the key.
- **Period averages vs. period end:** DAP is an average over the period; subscribers are
  counted at period end. This goes in the catalog `kind`/definition, and the UI already
  distinguishes flows from levels.
- **Scale words and rounding:** "3.54 billion" vs "3,543 million". Normalize, then compare
  within rounding tolerance.
- **YoY-only disclosures:** some KPIs are given only as "+11% YoY". Store them as a
  percent-unit KPI; don't back-solve absolute values.
- **Segments:** Uber trips are split into Mobility and Delivery. Model this as `segment`
  rather than separate KPIs.
- **Discontinued metrics:** e.g. Netflix stopped reporting memberships in 2025. Set
  `valid_to` and end the series cleanly.
- **Amended filings (8-K/A)** supersede the original.
- **Restatements:** prior-year comparatives sometimes differ from the originally
  reported value. Flag them via the cross-document check; don't overwrite silently.

---

## 6. Milestones

| # | Deliverable | Done when |
|---|---|---|
| M0 | `fetch.ts`: discover + download + clean releases for 4 companies | 48 releases cached as `.md`, tables intact on spot check |
| M1 | META catalog (model-proposed, human-edited) + ground-truth labels | `data/catalog/META.json`, `data/eval/META.json` committed |
| M2 | `extract.ts` + `validate.ts` + `eval.ts` on META | Scorecard at or above the success bar |
| M3 | Expand to UBER, ABNB, DUOL (catalogs + UBER ground truth) | Scorecard holds across companies |
| M4 | `filings` provider wired into the UI; sample data removed for covered tickers | Company pages show real KPIs with quotes and links |
| M5 | Incremental updates: a job checks for new 8-K 2.02 filings and extracts only new ones | A new quarter appears without a manual backfill |
| M6 (stretch) | `/review` page; SPOT via 6-K; model/effort cost sweep | |

---

## 7. Cost and setup

- **Rough cost:** a release is about 10–20K input tokens and about 2K output. On Opus 5.5
  that is ≈ $0.05–0.12 per document, so the 48-document backfill is single-digit
  dollars, roughly half that via Batch. Eval re-runs cost the same per pass.
- **Dependencies:** `@anthropic-ai/sdk`, `zod`, an HTML→markdown converter that handles
  tables (e.g. `turndown` + the GFM tables plugin), and `tsx` to run the scripts.
- **Auth:** run `ant auth login` once (browser sign-in, no key to manage), or set
  `ANTHROPIC_API_KEY` in `.env.local`. Scripts use the zero-arg `new Anthropic()`
  client, which picks up either.
- **File layout:**
  ```
  scripts/kpi/{fetch,catalog,extract,validate,eval}.ts
  src/lib/extraction/{schema,sec-filings,normalize}.ts   # shared by scripts + provider
  data/{raw,catalog,kpis,eval}/
  ```

---

## 8. Open questions

1. **Model provider path:** call the Anthropic API directly (as planned), or route
   through Vercel AI Gateway if we deploy on Vercel and want unified billing?
2. **Raw filings in git:** commit `data/raw/` for reproducibility (a few MB), or
   gitignore it and treat it as a cache?
3. **Target universe after the prototype:** a curated list (e.g. top 100 consumer/tech
   names), or on demand when a user searches a company without coverage? On-demand
   needs the catalog step to run without a human, which is a different quality bar.
