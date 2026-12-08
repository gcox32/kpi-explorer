/**
 * Extract + validate for one company, persisted in Postgres.
 *
 * An exhibit is re-extracted only when its latest successful run is out of date:
 * different document text, prompt version, model, effort or active catalog version.
 */
import type { Catalog } from "./catalog";
import { getCompany } from "./companies";
import { EXTRACT_PROMPT_VERSION, extractDocument } from "./extract";
import { DEFAULT_MODEL, type Effort } from "./llm";
import {
  getActiveCatalog,
  getDocumentText,
  getFilings,
  getLatestRuns,
  getObservations,
  insertRun,
  saveValidation,
  type CatalogRow,
  type ExhibitRow,
  type FilingRow,
  type ObservationRow,
  type RunRow,
} from "./repo";
import { crossValidate, statusOf, validateObservation, type ValidatedObservation } from "./validate";

export async function requireActiveCatalog(ticker: string): Promise<CatalogRow & { catalog: Catalog }> {
  const row = await getActiveCatalog(ticker);
  if (!row) throw new Error(`${ticker} has no active catalog: npm run kpi:catalog -- activate ${ticker}`);
  return { ...row, catalog: { ticker, kpis: row.kpis } };
}

export interface ExtractOptions {
  model?: string;
  effort?: Effort;
  force?: boolean;
  concurrency?: number;
  /** Only these accessions (default: all filings). */
  accessions?: string[];
  log?: (line: string) => void;
}

export type RunFreshness = "current" | "stale" | "missing" | "failed";

/** Is this run still a valid extraction of the exhibit as it stands? */
export function runFreshness(
  run: RunRow | undefined,
  exhibit: ExhibitRow,
  catalogVersion: number | null,
  want?: { model?: string; effort?: Effort },
): { state: RunFreshness; reason?: string } {
  if (!run) return { state: "missing" };
  if (run.status === "failed") return { state: "failed", reason: run.error ?? "failed" };
  if (run.promptVersion !== EXTRACT_PROMPT_VERSION) return { state: "stale", reason: `prompt ${run.promptVersion} → ${EXTRACT_PROMPT_VERSION}` };
  if (exhibit.text && run.documentTextId !== exhibit.text.id) return { state: "stale", reason: "document text changed" };
  if (catalogVersion !== null && run.catalogVersion !== catalogVersion) return { state: "stale", reason: `catalog v${run.catalogVersion} → v${catalogVersion}` };
  if (want?.effort && run.effort !== want.effort) return { state: "stale", reason: `effort ${run.effort} → ${want.effort}` };
  if (want?.model && !run.model.startsWith(want.model)) return { state: "stale", reason: `model ${run.model} → ${want.model}` };
  return { state: "current" };
}

export interface ExtractSummary {
  extracted: number;
  reused: number;
  failed: { exhibit: string; error: string }[];
}

export async function extractCompany(ticker: string, opts: ExtractOptions = {}): Promise<ExtractSummary> {
  const company = await getCompany(ticker);
  const active = await requireActiveCatalog(ticker);
  const model = opts.model ?? DEFAULT_MODEL;
  const effort = opts.effort ?? "medium";
  const log = opts.log ?? (() => {});

  const filings = await getFilings(ticker, { accessions: opts.accessions });
  const latest = new Map((await getLatestRuns(ticker)).map((r) => [r.exhibitId, r]));
  const jobs = filings.flatMap((filing) => filing.exhibits.map((exhibit) => ({ filing, exhibit })));

  const summary: ExtractSummary = { extracted: 0, reused: 0, failed: [] };

  const runOne = async ({ filing, exhibit }: { filing: FilingRow; exhibit: ExhibitRow }) => {
    const label = `${filing.accession} ${exhibit.type}`;
    if (!exhibit.text) { summary.failed.push({ exhibit: label, error: "no cleaned text; run kpi:fetch" }); return; }
    const fresh = runFreshness(latest.get(exhibit.id), exhibit, active.version, { model, effort });
    if (fresh.state === "current" && !opts.force) { summary.reused++; return; }

    const base = {
      exhibitId: exhibit.id, documentTextId: exhibit.text.id, ticker, catalogVersion: active.version,
      promptVersion: EXTRACT_PROMPT_VERSION, effort,
    };
    try {
      const markdown = await getDocumentText(exhibit.text.id);
      const out = await extractDocument({ company, catalog: active.catalog, filing, exhibit, markdown, model, effort });
      await insertRun({ ...base, model: out.model, usage: out.usage, result: out.result });
      summary.extracted++;
      log(`  ${filing.filingDate} ${label}: ${out.result.observations.length} obs · in ${out.usage.input} (cache ${out.usage.cacheRead}) out ${out.usage.output}`);
    } catch (e) {
      const error = String((e as Error).message ?? e);
      await insertRun({ ...base, model, error });
      summary.failed.push({ exhibit: label, error });
      log(`  ! ${label}: ${error}`);
    }
  };

  // Warm the prompt cache with one document, then run the rest a few at a time.
  const queue = [...jobs];
  const first = queue.shift();
  if (first) await runOne(first);
  await Promise.all(
    Array.from({ length: opts.concurrency ?? 4 }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) await runOne(job);
    }),
  );
  return summary;
}

export interface ValidatedCompany {
  observations: (ValidatedObservation & { review: ObservationRow["review"]; runId: number })[];
  runs: RunRow[];
  filings: FilingRow[];
  catalog: (CatalogRow & { catalog: Catalog }) | null;
}

/**
 * Validate the latest successful run of every exhibit against its own text and the
 * active catalog, then across documents. Statuses are written back to the database.
 */
export async function validateCompany(ticker: string, opts: { save?: boolean } = {}): Promise<ValidatedCompany> {
  const company = await getCompany(ticker);
  const active = await getActiveCatalog(ticker);
  const filings = await getFilings(ticker);
  const runs = await getLatestRuns(ticker, { succeededOnly: true });
  if (!active || !runs.length) return { observations: [], runs, filings, catalog: active && { ...active, catalog: { ticker, kpis: active.kpis } } };
  const catalog: Catalog = { ticker, kpis: active.kpis };

  const exhibitById = new Map(filings.flatMap((f) => f.exhibits.map((x) => [x.id, { filing: f, exhibit: x }] as const)));
  const texts = new Map<number, string>();
  for (const r of runs) if (!texts.has(r.documentTextId)) texts.set(r.documentTextId, await getDocumentText(r.documentTextId));
  const runById = new Map(runs.map((r) => [r.id, r]));

  const rows = await getObservations(runs.map((r) => r.id));
  const observations = rows.map((o) => {
    const run = runById.get(o.runId)!;
    const { filing, exhibit } = exhibitById.get(run.exhibitId)!;
    const checks = validateObservation(o, {
      document: texts.get(run.documentTextId)!,
      catalog,
      fiscalYearEndMonth: company.fiscalYearEndMonth,
      filingDate: filing.filingDate,
    });
    return {
      ...o,
      status: statusOf(checks),
      checks,
      source: { accession: filing.accession, exhibit: exhibit.type, filing_date: filing.filingDate, url: exhibit.url },
    };
  });
  crossValidate(observations);

  if (opts.save !== false) {
    const before = new Map(rows.map((r) => [r.id, JSON.stringify([r.status, r.checks])]));
    await saveValidation(observations.filter((o) => before.get(o.id) !== JSON.stringify([o.status, o.checks])));
  }
  return { observations, runs, filings, catalog: { ...active, catalog } };
}
