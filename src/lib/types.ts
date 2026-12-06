/** A company we can look up. CIK is the SEC's stable identifier; ticker is for URLs/display. */
export interface Company {
  cik: string; // zero-padded to 10 digits
  ticker: string;
  name: string;
}

export type KpiUnit = "count" | "currency" | "percent" | "ratio";

/**
 * - "flow": measured over a period (revenue, trips, nights booked) → bars
 * - "level": a snapshot or period average (DAU, subscribers, shares outstanding) → line
 */
export type KpiKind = "flow" | "level";

export type KpiCategory = "operating" | "financial";

export interface KpiSource {
  label: string; // e.g. "10-Q filed 2026-10-22"
  url?: string;
}

export interface KpiPoint {
  periodEnd: string; // ISO date
  periodStart?: string; // ISO date, for flows
  value: number; // base units: people, USD, etc. (no scaling)
  source?: KpiSource;
  /** True when computed rather than reported directly (e.g. Q4 = FY − 9M YTD). */
  derived?: boolean;
}

export interface KpiProvenance {
  provider: string; // provider id
  providerLabel: string; // human label
  /** Illustrative data that must never be read as reported figures. */
  isSample: boolean;
  note?: string;
}

export interface KpiSeries {
  id: string; // stable within a company, e.g. "family-dap"
  name: string;
  description?: string;
  unit: KpiUnit;
  /** ISO currency code when unit is "currency". */
  currency?: string;
  kind: KpiKind;
  category: KpiCategory;
  frequency: "quarterly" | "annual";
  points: KpiPoint[]; // sorted ascending by periodEnd
  provenance: KpiProvenance;
}
