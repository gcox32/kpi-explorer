import "server-only";
import type { Company, KpiSeries } from "../types";
import { filingsProvider } from "./filings";
import { secFinancialsProvider } from "./sec-financials";
import type { KpiProvider } from "./types";

/**
 * Provider order matters: when two providers return a series with the same id,
 * the earlier one wins. Put the most authoritative sources first.
 */
const PROVIDERS: KpiProvider[] = [filingsProvider, secFinancialsProvider];

export interface CompanyKpis {
  series: KpiSeries[];
  errors: { provider: string; message: string }[];
}

export async function getCompanyKpis(company: Company): Promise<CompanyKpis> {
  const covered = await Promise.all(PROVIDERS.map((p) => p.covers(company)));
  const active = PROVIDERS.filter((_, i) => covered[i]);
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
  return { series: [...byId.values()], errors };
}
