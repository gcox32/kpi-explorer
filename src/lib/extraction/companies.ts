/**
 * Companies covered by the filing-extraction pipeline. The list lives in Postgres
 * (kpi.companies); add and remove companies with `npm run kpi:company`.
 */
import { findCompany } from "./repo";

export interface ExtractionCompany {
  ticker: string;
  cik: string; // zero-padded to 10 digits
  name: string;
  /** Form types that carry the quarterly earnings release. */
  releaseForms: ("8-K" | "8-K/A" | "6-K")[];
  /** Month (1–12) in which the fiscal year ends. 12 = calendar year. */
  fiscalYearEndMonth: number;
}

/** A pipeline company, or an error that says how to add it. */
export async function getCompany(ticker: string): Promise<ExtractionCompany> {
  const c = await findCompany(ticker);
  if (!c) throw new Error(`${ticker.toUpperCase()} is not in the pipeline: npm run kpi:company -- add ${ticker.toUpperCase()}`);
  return c;
}
