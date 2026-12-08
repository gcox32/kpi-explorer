import { cacheLife, cacheTag } from "next/cache";
import type { ExtractionCompany } from "../extraction/companies";
import { listCatalogedCompanies } from "../extraction/repo";
import { getCompanyStatus, type PointStatus, type SeriesPoint } from "../extraction/status";
import type { Company, KpiSeries } from "../types";
import type { KpiProvider } from "./types";

/**
 * Operating KPIs extracted from earnings releases (8-K EX-99) by the pipeline.
 *
 * Publishes only points a person or the validator has signed off on: verified,
 * approved, or corrected (shown at the corrected value). Points awaiting review,
 * rejected, or dismissed never reach a chart.
 */
const PUBLISHED: ReadonlySet<PointStatus> = new Set(["verified", "approved", "corrected"]);

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Cache tag for a company's published KPIs. Server actions that change what is
 * published (reviews, re-runs, re-validation) call updateTag with it.
 */
export const companyKpisTag = (ticker: string) => `kpis:${ticker.toUpperCase()}`;

/**
 * Pipeline companies with an active catalog (the ones that can have published KPIs),
 * cached across instances. Drives the home page and search badges as well as this
 * provider. Companies are added from the CLI, so the hourly lifetime is what picks them up.
 */
export async function getPublishedCompanies(): Promise<ExtractionCompany[]> {
  "use cache: remote";
  cacheTag("pipeline-companies");
  cacheLife("hours");
  return listCatalogedCompanies();
}

const pipelineTicker = async (c: Company) => (await getPublishedCompanies()).find((x) => x.cik === c.cik)?.ticker;

export const filingsProvider: KpiProvider = {
  id: "filings",
  label: "Earnings releases",
  covers: async (c: Company) => (await pipelineTicker(c)) !== undefined,
  getSeries: async (company: Company) => {
    const ticker = await pipelineTicker(company);
    return ticker ? getPublishedSeries(ticker) : [];
  },
};

/**
 * Published series for one company, cached. Invalidated on demand by the pipeline's
 * server actions; the hourly lifetime is a backstop for changes made outside them
 * (the kpi:* CLI scripts write straight to the database).
 *
 * `remote`: company pages render at request time (dynamic ticker), and serverless
 * instances don't share memory, so an in-memory cache would mostly miss. The remote
 * handler is shared across instances where the host provides one; with no
 * `cacheHandlers.remote` configured (local dev) Next.js falls back to in-memory.
 */
async function getPublishedSeries(ticker: string): Promise<KpiSeries[]> {
  "use cache: remote";
  cacheTag(companyKpisTag(ticker));
  cacheLife("hours");

  const status = await getCompanyStatus(ticker);
  if (!status?.catalog) return [];

  const out: KpiSeries[] = [];
  for (const kpi of status.catalog.kpis) {
    // Discontinued metrics stay in the catalog so extraction maps old wording correctly,
    // but within our window they're a point or two: not worth a chart.
    if (kpi.valid_to) continue;

    // One series per segment (null = the company total).
    const bySegment = new Map<string | null, SeriesPoint[]>();
    for (const p of status.points) {
      if (p.kpiId !== kpi.id || !PUBLISHED.has(p.status)) continue;
      bySegment.set(p.segment, [...(bySegment.get(p.segment) ?? []), p]);
    }

    for (const [segment, points] of bySegment) {
      const reviewed = points.filter((p) => p.status !== "verified").length;
      out.push({
        id: segment ? `${kpi.id}--${slug(segment)}` : kpi.id,
        name: segment ? `${kpi.name} · ${segment}` : kpi.name,
        description: `${kpi.definition} Basis: ${kpi.basis}`,
        unit: kpi.unit,
        currency: kpi.unit === "currency" ? "USD" : undefined,
        kind: kpi.kind,
        category: "operating",
        frequency: "quarterly",
        points: points
          .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd))
          .map((p) => ({
            periodEnd: p.periodEnd,
            value: p.value,
            source: {
              label: `${p.chosen.source.exhibit} filed ${p.chosen.source.filing_date}${p.status === "corrected" ? " (corrected)" : ""}`,
              url: p.chosen.source.url,
            },
          })),
        provenance: {
          provider: "filings",
          providerLabel: "Earnings releases (8-K)",
          note: `Extracted and validated${reviewed ? `; ${reviewed} point${reviewed === 1 ? "" : "s"} human-reviewed` : ""}`,
        },
      });
    }
  }
  return out;
}
