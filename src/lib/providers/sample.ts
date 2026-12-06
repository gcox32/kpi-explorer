import type { Company, KpiCategory, KpiKind, KpiPoint, KpiSeries, KpiUnit } from "../types";
import type { KpiProvider } from "./types";

/**
 * SAMPLE DATA: synthetic, illustrative values. NOT reported figures.
 *
 * The KPI *definitions* reflect metrics these companies actually disclose, so the
 * UI can be built against realistic shapes. The *numbers* are generated and are
 * flagged `isSample: true`, and the UI labels them as such. Replace with a real
 * provider (see README → Data sources).
 */

interface SampleKpi {
  id: string;
  name: string;
  description: string;
  unit: KpiUnit;
  kind: KpiKind;
  category?: KpiCategory;
  /** Rough magnitude of the most recent quarter and quarterly growth rate. */
  latest: number;
  qoqGrowth: number;
  /** Optional Q4 seasonality bump (flows only), e.g. 0.08 = +8%. */
  q4Bump?: number;
}

const CATALOG: Record<string, SampleKpi[]> = {
  META: [
    { id: "family-dap", name: "Family daily active people (DAP)", description: "Average daily unique people using at least one Family of Apps product.", unit: "count", kind: "level", latest: 3.5e9, qoqGrowth: 0.012 },
    { id: "arpp", name: "Average revenue per person (ARPP)", description: "Family of Apps revenue divided by average Family monthly active people.", unit: "currency", kind: "flow", latest: 14, qoqGrowth: 0.03, q4Bump: 0.15 },
    { id: "ad-impressions-growth", name: "Ad impressions growth (YoY)", description: "Year-over-year change in ad impressions served across Family of Apps.", unit: "percent", kind: "level", latest: 0.11, qoqGrowth: 0.0 },
  ],
  UBER: [
    { id: "mapcs", name: "Monthly active platform consumers (MAPCs)", description: "Unique consumers completing a Mobility or Delivery trip in a month, averaged over the quarter.", unit: "count", kind: "level", latest: 1.8e8, qoqGrowth: 0.035 },
    { id: "trips", name: "Trips", description: "Completed Mobility rides and Delivery orders in the quarter.", unit: "count", kind: "flow", latest: 3.4e9, qoqGrowth: 0.045, q4Bump: 0.05 },
    { id: "gross-bookings", name: "Gross bookings", description: "Total dollar value of Mobility and Delivery transactions, including fees and tips.", unit: "currency", kind: "flow", latest: 5.0e10, qoqGrowth: 0.04, q4Bump: 0.05 },
  ],
  ABNB: [
    { id: "nights-booked", name: "Nights and experiences booked", description: "Nights booked for stays plus seats booked for experiences, net of cancellations.", unit: "count", kind: "flow", latest: 1.3e8, qoqGrowth: 0.02, q4Bump: -0.12 },
    { id: "gbv", name: "Gross booking value (GBV)", description: "Dollar value of bookings on the platform in the period, including host earnings and fees.", unit: "currency", kind: "flow", latest: 2.3e10, qoqGrowth: 0.02, q4Bump: -0.15 },
    { id: "adr", name: "Average daily rate (ADR)", description: "GBV from stays divided by nights booked.", unit: "currency", kind: "level", latest: 170, qoqGrowth: 0.005 },
  ],
  SPOT: [
    { id: "maus", name: "Monthly active users (MAUs)", description: "Unique users who consumed content at least once in the last 30 days of the period.", unit: "count", kind: "level", latest: 7.2e8, qoqGrowth: 0.025 },
    { id: "premium-subs", name: "Premium subscribers", description: "Users who completed registration and activated a payment method for Premium.", unit: "count", kind: "level", latest: 2.8e8, qoqGrowth: 0.025 },
  ],
  DUOL: [
    { id: "dau", name: "Daily active users (DAUs)", description: "Average daily unique users who engaged with a learning activity in the quarter.", unit: "count", kind: "level", latest: 5.0e7, qoqGrowth: 0.08 },
    { id: "paid-subs", name: "Paid subscribers", description: "Users with an active paid subscription at period end.", unit: "count", kind: "level", latest: 1.1e7, qoqGrowth: 0.08 },
    { id: "dau-mau", name: "DAU / MAU ratio", description: "Daily active users divided by monthly active users — a stickiness measure.", unit: "percent", kind: "level", latest: 0.36, qoqGrowth: 0.012 },
  ],
};

export const SAMPLE_TICKERS = Object.keys(CATALOG);

const QUARTERS = 12;
const LAST_QUARTER_END = new Date(Date.UTC(2026, 8, 30)); // 2026-09-30

function quarterEnds(n: number): string[] {
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(LAST_QUARTER_END);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - i * 3 + 1);
    d.setUTCDate(0); // last day of the target month
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** Deterministic pseudo-noise so sample charts are stable across renders. */
function noise(seed: string, i: number): number {
  let h = 2166136261;
  for (const ch of `${seed}:${i}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) / 0xffffffff - 0.5) * 2; // −1…1
}

function generate(ticker: string, k: SampleKpi): KpiPoint[] {
  const ends = quarterEnds(QUARTERS);
  return ends.map((periodEnd, i) => {
    const back = QUARTERS - 1 - i;
    let v = k.latest / Math.pow(1 + k.qoqGrowth, back);
    if (k.q4Bump && periodEnd.endsWith("12-31")) v *= 1 + k.q4Bump;
    v *= 1 + noise(`${ticker}/${k.id}`, i) * 0.015;
    const value = k.unit === "percent" ? Math.round(v * 1000) / 1000 : k.unit === "currency" && v < 1000 ? Math.round(v * 100) / 100 : Math.round(v);
    return { periodEnd, value, source: { label: "Sample data (synthetic)" } };
  });
}

export const sampleProvider: KpiProvider = {
  id: "sample",
  label: "Sample data",
  covers: (c: Company) => c.ticker in CATALOG,
  async getSeries(company: Company): Promise<KpiSeries[]> {
    const kpis = CATALOG[company.ticker] ?? [];
    return kpis.map((k) => ({
      id: k.id,
      name: k.name,
      description: k.description,
      unit: k.unit,
      currency: k.unit === "currency" ? "USD" : undefined,
      kind: k.kind,
      category: k.category ?? "operating",
      frequency: "quarterly",
      points: generate(company.ticker, k),
      provenance: {
        provider: "sample",
        providerLabel: "Sample data",
        isSample: true,
        note: "Synthetic values for UI development — not reported figures.",
      },
    }));
  },
};
