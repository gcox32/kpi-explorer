import type { Company, KpiSeries } from "../types";

/**
 * A source of KPI series for a company. Providers are independent and are
 * merged by the registry; one failing provider never blocks the others.
 */
export interface KpiProvider {
  id: string;
  label: string;
  /** Cheap check (may be a cached lookup): can this provider possibly have data for the company? */
  covers(company: Company): boolean | Promise<boolean>;
  getSeries(company: Company): Promise<KpiSeries[]>;
}
