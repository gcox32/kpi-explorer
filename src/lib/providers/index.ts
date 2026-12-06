import "server-only";
import type { Company, KpiSeries } from "../types";
import { filingsProvider } from "./filings";
import { sampleProvider } from "./sample";
import { secFinancialsProvider } from "./sec-financials";
import type { KpiProvider } from "./types";

/**
 * Provider order matters: when two providers return a series with the same id,
 * the earlier one wins. Put the most authoritative sources first.
 */
const PROVIDERS: KpiProvider[] = [filingsProvider, sampleProvider, secFinancialsProvider];

export interface CompanyKpis {
  series: KpiSeries[];
  errors: { provider: string; message: string }[];
}

export async function getCompanyKpis(company: Company): Promise<CompanyKpis> {
  const active = PROVIDERS.filter((p) => p.covers(company));
  const results = await Promise.allSettled(active.map((p) => p.getSeries(company)));

  const byId = new Map<string, KpiSeries>();
  const errors: CompanyKpis["errors"] = [];
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      errors.push({ provider: active[i].label, message: String(r.reason?.message ?? r.reason) });
      return;
    }
    for (const s of r.value) if (!byId.has(s.id) && s.points.length) byId.set(s.id, s);
  });
  let series = [...byId.values()];
  // Never mix sample and reported operating KPIs: once real ones exist, drop the samples.
  if (series.some((s) => s.category === "operating" && !s.provenance.isSample)) {
    series = series.filter((s) => !s.provenance.isSample);
  }
  return { series, errors };
}
