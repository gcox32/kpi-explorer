/**
 * Read-only pipeline status for the backend view, straight from Postgres.
 * Never calls the model and never re-validates: it shows what is stored.
 */
import { existsSync } from "node:fs";
import type { Catalog } from "./catalog";
import type { ExtractionCompany } from "./companies";
import { runFreshness, type RunFreshness } from "./pipeline";
import {
  findCompany,
  getActiveCatalog,
  getFilings,
  getLatestCatalog,
  getLatestRuns,
  getObservations,
  listCompanies,
  type CatalogRow,
  type ExhibitRow,
  type FilingRow,
  type ObservationRow,
  type RunRow,
} from "./repo";
import { groundTruthPath, readGroundTruth, type GroundTruth } from "./schema";
import { seriesKey, type Status, type ValidatedObservation } from "./validate";

export type ExtractionState = RunFreshness;

export interface ExhibitStatus {
  filing: FilingRow;
  exhibit: ExhibitRow;
  state: ExtractionState;
  reason?: string;
  run?: RunRow;
  observationCount: number;
}

export type StatusObservation = ValidatedObservation & { review: ObservationRow["review"]; runId: number };

/** Validation status, overridden by a human decision when there is one. */
export type PointStatus = Status | "approved" | "corrected" | "dismissed";

export function effectiveStatus(o: StatusObservation): PointStatus {
  switch (o.review?.decision) {
    case "approve": return "approved";
    case "correct": return "corrected";
    case "reject": return "dismissed";
    default: return o.status;
  }
}

/** The value to show: a reviewer's correction wins over what was extracted. */
export const effectiveValue = (o: StatusObservation) =>
  o.review?.decision === "correct" && o.review.correctedValue !== null ? o.review.correctedValue : o.value;

const RANK: Record<PointStatus, number> = { approved: 0, corrected: 0, verified: 1, needs_review: 2, rejected: 3, dismissed: 4 };

/** One resolved point of a KPI series: the value we'd show, plus every observation behind it. */
export interface SeriesPoint {
  kpiId: string;
  segment: string | null;
  periodEnd: string;
  /** Human-reviewed first, then verified, then needs-review; latest filing breaks ties. */
  chosen: StatusObservation;
  value: number;
  status: PointStatus;
  observations: StatusObservation[];
  agreeing: number; // other filings with the same value (cross-checks passed)
}

export interface CompanyStatus {
  company: ExtractionCompany;
  catalog: (CatalogRow & { catalog: Catalog }) | null;
  proposedCatalog: CatalogRow | null;
  groundTruth: GroundTruth | null;
  filings: FilingRow[];
  exhibits: ExhibitStatus[];
  observations: StatusObservation[];
  points: SeriesPoint[];
  counts: Record<Status, number> & { reviewed: number; points: number };
  catalogSuggestions: { name: string; filings: number }[];
  cost: { input: number; output: number; cacheRead: number };
}

export async function getCompanyStatus(ticker: string): Promise<CompanyStatus | null> {
  const company = await findCompany(ticker);
  if (!company) return null;

  const [filings, active, proposed, latestRuns, okRuns] = await Promise.all([
    getFilings(company.ticker),
    getActiveCatalog(company.ticker),
    getLatestCatalog(company.ticker, "proposed"),
    getLatestRuns(company.ticker),
    getLatestRuns(company.ticker, { succeededOnly: true }),
  ]);
  const rows = await getObservations(okRuns.map((r) => r.id));
  const groundTruth = existsSync(groundTruthPath(company.ticker)) ? readGroundTruth(company.ticker) : null;

  const latestByExhibit = new Map(latestRuns.map((r) => [r.exhibitId, r]));
  const okRunById = new Map(okRuns.map((r) => [r.id, r]));
  const exhibitById = new Map(filings.flatMap((f) => f.exhibits.map((x) => [x.id, { filing: f, exhibit: x }] as const)));

  const observations: StatusObservation[] = rows.map((o) => {
    const { filing, exhibit } = exhibitById.get(okRunById.get(o.runId)!.exhibitId)!;
    return { ...o, source: { accession: filing.accession, exhibit: exhibit.type, filing_date: filing.filingDate, url: exhibit.url } };
  });

  const obsPerRun = new Map<number, number>();
  for (const o of observations) obsPerRun.set(o.runId, (obsPerRun.get(o.runId) ?? 0) + 1);
  const exhibits: ExhibitStatus[] = filings.flatMap((filing) =>
    filing.exhibits.map((exhibit) => {
      const run = latestByExhibit.get(exhibit.id);
      const fresh = runFreshness(run, exhibit, active?.version ?? null);
      return { filing, exhibit, run, ...fresh, observationCount: run ? obsPerRun.get(run.id) ?? 0 : 0 };
    }),
  );

  // Resolve one point per KPI/segment/period.
  const groups = new Map<string, StatusObservation[]>();
  for (const o of observations) groups.set(seriesKey(o), [...(groups.get(seriesKey(o)) ?? []), o]);
  const points: SeriesPoint[] = [...groups.values()].map((obs) => {
    const ranked = [...obs].sort(
      (a, b) => RANK[effectiveStatus(a)] - RANK[effectiveStatus(b)] || b.source.filing_date.localeCompare(a.source.filing_date),
    );
    const chosen = ranked[0];
    const value = effectiveValue(chosen);
    return {
      kpiId: chosen.kpi_id,
      segment: chosen.segment,
      periodEnd: chosen.period_end,
      chosen,
      value,
      status: effectiveStatus(chosen),
      observations: ranked,
      agreeing: ranked.filter((o) => o !== chosen && RANK[effectiveStatus(o)] < 3 && effectiveValue(o) === value).length,
    };
  });
  points.sort((a, b) => a.kpiId.localeCompare(b.kpiId) || (a.segment ?? "").localeCompare(b.segment ?? "") || a.periodEnd.localeCompare(b.periodEnd));

  // Machine statuses of observations still awaiting a person; reviewed ones are counted apart.
  const counts = { verified: 0, needs_review: 0, rejected: 0, reviewed: 0, points: points.length };
  for (const o of observations) {
    if (o.review) counts.reviewed++;
    else counts[o.status]++;
  }

  const suggestions = new Map<string, number>();
  for (const r of okRuns) for (const n of new Set(r.otherKpisSeen)) suggestions.set(n, (suggestions.get(n) ?? 0) + 1);

  return {
    company,
    catalog: active && { ...active, catalog: { ticker: company.ticker, kpis: active.kpis } },
    proposedCatalog: proposed,
    groundTruth,
    filings,
    exhibits,
    observations,
    points,
    counts,
    catalogSuggestions: [...suggestions].map(([name, filings]) => ({ name, filings })).sort((a, b) => b.filings - a.filings),
    cost: okRuns.reduce(
      (a, r) => ({ input: a.input + r.inputTokens, output: a.output + r.outputTokens, cacheRead: a.cacheRead + r.cacheReadTokens }),
      { input: 0, output: 0, cacheRead: 0 },
    ),
  };
}

export async function getAllStatuses(): Promise<CompanyStatus[]> {
  const out = await Promise.all((await listCompanies()).map((c) => getCompanyStatus(c.ticker)));
  return out.filter((s): s is CompanyStatus => s !== null);
}
