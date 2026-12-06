/**
 * Companies covered by the filing-extraction pipeline.
 * Shared by the scripts in scripts/kpi/ and (later) the filings provider.
 */
export interface ExtractionCompany {
  ticker: string;
  cik: string; // zero-padded to 10 digits
  name: string;
  /** Form types that carry the quarterly earnings release. */
  releaseForms: ("8-K" | "8-K/A" | "6-K")[];
  /** Month (1–12) in which the fiscal year ends. 12 = calendar year. */
  fiscalYearEndMonth: number;
}

export const COMPANIES: ExtractionCompany[] = [
  { ticker: "META", cik: "0001326801", name: "Meta Platforms, Inc.", releaseForms: ["8-K", "8-K/A"], fiscalYearEndMonth: 12 },
  { ticker: "UBER", cik: "0001543151", name: "Uber Technologies, Inc", releaseForms: ["8-K", "8-K/A"], fiscalYearEndMonth: 12 },
  { ticker: "ABNB", cik: "0001559720", name: "Airbnb, Inc.", releaseForms: ["8-K", "8-K/A"], fiscalYearEndMonth: 12 },
  { ticker: "GOOGL", cik: "0001652044", name: "Alphabet Inc.", releaseForms: ["8-K", "8-K/A"], fiscalYearEndMonth: 12 },
  { ticker: "DUOL", cik: "0001562088", name: "Duolingo, Inc.", releaseForms: ["8-K", "8-K/A"], fiscalYearEndMonth: 12 },
  // Stretch goal (M6): foreign filer, quarterly results on 6-K.
  { ticker: "SPOT", cik: "0001639920", name: "Spotify Technology S.A.", releaseForms: ["6-K"], fiscalYearEndMonth: 12 },
];

export function getCompany(ticker: string): ExtractionCompany {
  const c = COMPANIES.find((x) => x.ticker === ticker.toUpperCase());
  if (!c) throw new Error(`Unknown ticker ${ticker}. Known: ${COMPANIES.map((x) => x.ticker).join(", ")}`);
  return c;
}
