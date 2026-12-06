/**
 * Per-company KPI catalog: data/catalog/{ticker}.json (human-reviewed, committed).
 * Extraction is a closed-set task against this catalog, so a metric keeps one id
 * across quarters. Definition changes become new entries with valid_from/valid_to.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { dataDir } from "./store";

export const KpiDefinition = z.object({
  id: z.string().describe("kebab-case, stable forever, e.g. 'family-dap'"),
  name: z.string().describe("Display name as the company writes it"),
  definition: z.string().describe("What is counted, from the company's own definition where available"),
  unit: z.enum(["count", "currency", "percent", "ratio"]),
  kind: z.enum(["flow", "level"]).describe("flow = summed over the period; level = point-in-time or average"),
  /** How the period is measured: matters for comparing points and for the extractor. */
  basis: z.string().describe("e.g. 'average over the last month of the quarter', 'as of quarter end', 'total for the quarter', 'YoY % change for the quarter'"),
  aliases: z.array(z.string()).describe("Exact phrases used in releases, including older names"),
  segments: z.array(z.string()).nullable().describe("Breakdowns reported alongside the total, e.g. ['mobility','delivery'], or null"),
  valid_from: z.string().nullable().describe("First period_end (ISO) this definition applies to, or null"),
  valid_to: z.string().nullable().describe("Last period_end (ISO) this definition applies to, or null if still reported"),
  notes: z.string().nullable(),
});
export type KpiDefinition = z.infer<typeof KpiDefinition>;

export const Catalog = z.object({
  ticker: z.string(),
  /** Quarterly releases only for now; full-year figures in Q4 releases are ignored. */
  kpis: z.array(KpiDefinition),
});
export type Catalog = z.infer<typeof Catalog>;

export const catalogPath = (ticker: string) => path.join(dataDir(), "catalog", `${ticker}.json`);

export function readCatalog(ticker: string): Catalog {
  return Catalog.parse(JSON.parse(readFileSync(catalogPath(ticker), "utf8")));
}
