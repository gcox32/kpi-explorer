/**
 * Extraction: one structured-output call per document, closed-set against the catalog.
 * The model must quote verbatim; validate.ts checks every quote deterministically.
 */
import { z } from "zod";
import type { Catalog } from "./catalog";
import type { ExtractionCompany } from "./companies";
import { callStructured, DEFAULT_MODEL, type Effort } from "./llm";
import type { ExhibitRef, ManifestEntry } from "./manifest";

/** Bump when SYSTEM or the schema changes: cached extractions with an older version are re-run. */
export const EXTRACT_PROMPT_VERSION = "extract@1";

export const Observation = z.object({
  kpi_id: z.string().describe("Must be an id from the catalog"),
  segment: z.string().nullable().describe("A segment from the catalog entry, or null for the total"),
  period_end: z.string().describe("ISO date (YYYY-MM-DD): last day of the fiscal quarter the value belongs to"),
  period_label: z.string().describe("The period as written, e.g. 'Q3 2025', 'September 2026', 'Three Months Ended September 30, 2025'"),
  value_as_written: z.string().describe("The number exactly as it appears in the quote, e.g. '3.64 billion', '4,061', '$59,819', '10%'"),
  scale: z.enum(["units", "thousands", "millions", "billions"]).describe("Multiplier implied by the text or the table's '(in millions)' header"),
  value: z.number().describe("Normalized to base units: 3.64 billion → 3640000000; 4,061 in millions → 4061000000; 10% → 0.1"),
  approximate: z.boolean().describe("True when hedged: 'approximately', 'about', 'more than', '~', 'nearly'"),
  quote: z.string().describe("Verbatim span copied character-for-character from the document that contains value_as_written; for a table, the whole table row"),
});
export type Observation = z.infer<typeof Observation>;

export const Extraction = z.object({
  observations: z.array(Observation),
  not_found: z.array(z.string()).describe("Catalog ids (in force for this period) absent from this document"),
  other_kpis_seen: z.array(z.string()).describe("Names of recurring operating metrics in the document that the catalog lacks"),
});
export type Extraction = z.infer<typeof Extraction>;

/** Stable per company → cached prefix. Keep byte-identical across documents. */
export function systemPrompt(company: ExtractionCompany, catalog: Catalog): string {
  return `You extract company-specific operating KPIs from SEC earnings releases into structured data.
Every value you return is checked by code against the document, so precision beats coverage.

Company: ${company.name} (${company.ticker}). Fiscal year ends in month ${company.fiscalYearEndMonth}; fiscal quarters end on the last day of every third month from there.

Rules:
1. Closed set. Only extract KPIs in the catalog below, by their id. Match on the catalog's definition and aliases, not on loose wording.
   A catalog entry applies only to periods within its valid_from / valid_to.
2. Quarterly values only. Q4 releases also report full-year figures, often in the same sentence
   ("increased by 18% and 12% year-over-year for the fourth quarter and full year 2025") — take only the quarter.
   Ignore nine-month / year-to-date columns, guidance and outlook.
3. Extract every period the document gives for a catalog KPI: the current quarter AND prior-period comparatives
   (e.g. the prior-year column of a table). Each is its own observation.
4. period_end is the last day of the fiscal quarter the value belongs to. A value "as of" a quarter-end date or
   "on average for" the quarter's last month belongs to that quarter. YoY growth rates belong to the quarter they describe.
5. quote: copy the exact text from the document, character for character — the sentence, or the full markdown table row
   (from the first "|" to the last "|"). Do not paraphrase, re-punctuate, fix typos or join text from different places.
   value_as_written must appear inside the quote exactly as written.
6. Numbers: value_as_written exactly as printed ("3.64 billion", "4,061", "$59,819", "10%", "(2)%").
   scale: the multiplier from the text ("billion") or the table header ("In millions"); "units" if none.
   value: value_as_written with the scale applied, in base units. Percentages as fractions (10% → 0.1, (2)% → -0.02).
   Currency in its own units (dollars), never thousands/millions.
7. Segments: use the catalog's segment names for breakdowns; segment null means the company-wide total.
8. If a catalog KPI in force for this period is absent from the document, list its id in not_found. Never guess or compute
   a value that is not printed (e.g. don't back out an absolute from a growth rate).
9. other_kpis_seen: names of recurring operating metrics present in the document but missing from the catalog
   (not GAAP financial lines). Empty if none.

Catalog:
${JSON.stringify(catalog.kpis, null, 2)}`;
}

export function userPrompt(filing: ManifestEntry, exhibit: ExhibitRef, markdown: string): string {
  return `Filing: ${filing.form} filed ${filing.filingDate} (accession ${filing.accession}), exhibit ${exhibit.type} "${exhibit.description}".
This release most likely reports the fiscal quarter ending ${filing.fiscalPeriodEnd}; trust the document's own text over this hint.

<document>
${markdown}
</document>`;
}

export interface ExtractionRecord {
  ticker: string;
  accession: string;
  exhibit: string; // EX-99.1
  file: string;
  filing_date: string;
  url: string;
  prompt_version: string;
  converter: string | undefined;
  text_sha256: string | undefined;
  model: string;
  effort: Effort;
  extracted_at: string;
  usage: { input: number; output: number; cache_read: number; cache_write: number };
  result: Extraction;
}

export async function extractDocument(opts: {
  company: ExtractionCompany;
  catalog: Catalog;
  filing: ManifestEntry;
  exhibit: ExhibitRef;
  markdown: string;
  model?: string;
  effort?: Effort;
}): Promise<ExtractionRecord> {
  const effort = opts.effort ?? "medium";
  const { data, model, usage } = await callStructured({
    schema: Extraction,
    system: systemPrompt(opts.company, opts.catalog),
    user: userPrompt(opts.filing, opts.exhibit, opts.markdown),
    model: opts.model ?? DEFAULT_MODEL,
    effort,
  });
  return {
    ticker: opts.company.ticker,
    accession: opts.filing.accession,
    exhibit: opts.exhibit.type,
    file: opts.exhibit.file,
    filing_date: opts.filing.filingDate,
    url: opts.exhibit.url,
    prompt_version: EXTRACT_PROMPT_VERSION,
    converter: opts.exhibit.converter,
    text_sha256: opts.exhibit.textSha256,
    model,
    effort,
    extracted_at: new Date().toISOString(),
    usage: {
      input: usage.input_tokens,
      output: usage.output_tokens,
      cache_read: usage.cache_read_input_tokens ?? 0,
      cache_write: usage.cache_creation_input_tokens ?? 0,
    },
    result: data,
  };
}
