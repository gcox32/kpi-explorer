/**
 * Read-only pipeline status for the backend view: what's fetched, cataloged,
 * extracted and validated per company. Never calls the model.
 */
import { existsSync } from "node:fs";
import { catalogPath, readCatalog, type Catalog } from "./catalog";
import { COMPANIES, type ExtractionCompany } from "./companies";
import { EXTRACT_PROMPT_VERSION, type ExtractionRecord } from "./extract";
import { readManifest, type ManifestEntry } from "./manifest";
import { loadCachedExtractions, validateCompany } from "./pipeline";
import { groundTruthPath, readGroundTruth, type GroundTruth } from "./schema";
import { filingStore } from "./store";
import { seriesKey, type Status, type ValidatedObservation } from "./validate";

export type ExtractionState = "current" | "stale" | "missing";

export interface ExhibitStatus {
  filing: ManifestEntry;
  exhibitType: string;
  file: string;
  url: string;
  state: ExtractionState;
  /** Why it is stale, e.g. "prompt extract@1 → extract@2". */
  staleReason?: string;
  record?: ExtractionRecord;
}

/** One resolved point of a KPI series: the value we'd show, plus every observation behind it. */
export interface SeriesPoint {
  kpiId: string;
  segment: string | null;
  periodEnd: string;
  chosen: ValidatedObservation; // latest non-rejected filing wins
  status: Status;
  observations: ValidatedObservation[];
  agreeing: number; // other filings with the same value (cross-checks passed)
}

export interface CompanyStatus {
  company: ExtractionCompany;
  catalog: Catalog | null;
  hasProposedCatalog: boolean;
  groundTruth: GroundTruth | null;
  filings: ManifestEntry[];
  exhibits: ExhibitStatus[];
  observations: ValidatedObservation[];
  points: SeriesPoint[];
  counts: Record<Status, number> & { points: number };
  catalogSuggestions: { name: string; filings: number }[];
  cost: { input: number; output: number; cacheRead: number };
}

function exhibitState(exhibit: ManifestEntry["exhibits"][number], rec: ExtractionRecord | undefined): Pick<ExhibitStatus, "state" | "staleReason"> {
  if (!rec) return { state: "missing" };
  if (rec.prompt_version !== EXTRACT_PROMPT_VERSION) return { state: "stale", staleReason: `prompt ${rec.prompt_version} → ${EXTRACT_PROMPT_VERSION}` };
  if (rec.text_sha256 !== exhibit.textSha256) return { state: "stale", staleReason: "document text changed since extraction" };
  return { state: "current" };
}

export async function getCompanyStatus(ticker: string): Promise<CompanyStatus | null> {
  const company = COMPANIES.find((c) => c.ticker === ticker.toUpperCase());
  if (!company) return null;
  const store = filingStore();

  const filings = await readManifest(store, company.ticker);
  const catalog = existsSync(catalogPath(company.ticker)) ? readCatalog(company.ticker) : null;
  const groundTruth = existsSync(groundTruthPath(company.ticker)) ? readGroundTruth(company.ticker) : null;
  const records = catalog ? await loadCachedExtractions(company.ticker) : [];
  const byFile = new Map(records.map((r) => [r.file, r]));

  const exhibits: ExhibitStatus[] = filings.flatMap((filing) =>
    filing.exhibits.map((x) => ({
      filing,
      exhibitType: x.type,
      file: x.file,
      url: x.url,
      record: byFile.get(x.file),
      ...exhibitState(x, byFile.get(x.file)),
    })),
  );

  const observations = catalog && records.length ? await validateCompany(company.ticker, records) : [];

  // Resolve one point per KPI/segment/period.
  const groups = new Map<string, ValidatedObservation[]>();
  for (const o of observations) groups.set(seriesKey(o), [...(groups.get(seriesKey(o)) ?? []), o]);
  const points: SeriesPoint[] = [...groups.values()].map((obs) => {
    const ranked = [...obs].sort(
      (a, b) => Number(a.status === "rejected") - Number(b.status === "rejected") || b.source.filing_date.localeCompare(a.source.filing_date),
    );
    const chosen = ranked[0];
    return {
      kpiId: chosen.kpi_id,
      segment: chosen.segment,
      periodEnd: chosen.period_end,
      chosen,
      status: chosen.status,
      observations: obs,
      agreeing: obs.filter((o) => o !== chosen && o.status !== "rejected" && o.value === chosen.value).length,
    };
  });
  points.sort((a, b) => a.kpiId.localeCompare(b.kpiId) || (a.segment ?? "").localeCompare(b.segment ?? "") || a.periodEnd.localeCompare(b.periodEnd));

  const counts = { verified: 0, needs_review: 0, rejected: 0, points: points.length };
  for (const o of observations) counts[o.status]++;

  const suggestions = new Map<string, number>();
  for (const r of records) for (const n of new Set(r.result.other_kpis_seen)) suggestions.set(n, (suggestions.get(n) ?? 0) + 1);

  return {
    company,
    catalog,
    hasProposedCatalog: existsSync(catalogPath(company.ticker).replace(/\.json$/, ".proposed.json")),
    groundTruth,
    filings,
    exhibits,
    observations,
    points,
    counts,
    catalogSuggestions: [...suggestions].map(([name, filings]) => ({ name, filings })).sort((a, b) => b.filings - a.filings),
    cost: records.reduce(
      (a, r) => ({ input: a.input + r.usage.input, output: a.output + r.usage.output, cacheRead: a.cacheRead + r.usage.cache_read }),
      { input: 0, output: 0, cacheRead: 0 },
    ),
  };
}

export async function getAllStatuses(): Promise<CompanyStatus[]> {
  const out: CompanyStatus[] = [];
  for (const c of COMPANIES) {
    const s = await getCompanyStatus(c.ticker);
    if (s) out.push(s);
  }
  return out;
}
