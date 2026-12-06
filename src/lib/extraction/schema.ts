/** Shapes shared by the extractor, validator, eval and (later) the filings provider. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { dataDir } from "./store";

/** One hand-checked point: data/eval/{ticker}.json (committed). */
export const GroundTruthLabel = z.object({
  kpi_id: z.string(),
  segment: z.string().nullable(),
  period_end: z.string(), // ISO date: the key, never a label like "Q3 2026"
  value: z.number(), // base units; percents as fractions (10% → 0.1)
  value_as_written: z.string(),
  accession: z.string(), // the filing the label was read from
  quote: z.string(), // verbatim span from that filing's cleaned text
  /** False until a person has checked the value against the filing. */
  reviewed: z.boolean(),
  note: z.string().optional(),
});
export type GroundTruthLabel = z.infer<typeof GroundTruthLabel>;

export const GroundTruth = z.object({
  ticker: z.string(),
  /** Every catalog KPI value present in the labelled filings. A catalog KPI with no label for a filing is expected to be not_found. */
  labels: z.array(GroundTruthLabel),
});
export type GroundTruth = z.infer<typeof GroundTruth>;

export const groundTruthPath = (ticker: string) => path.join(dataDir(), "eval", `${ticker}.json`);

export function readGroundTruth(ticker: string): GroundTruth {
  return GroundTruth.parse(JSON.parse(readFileSync(groundTruthPath(ticker), "utf8")));
}
