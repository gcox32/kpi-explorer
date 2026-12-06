/**
 * Extract + validate for one company, over every filing in its manifest.
 * Extractions are cached in the filing store at "{ticker}/extractions/{file}.json"
 * and reused while the prompt version, document text, model and effort are unchanged.
 */
import { readCatalog } from "./catalog";
import { getCompany } from "./companies";
import { EXTRACT_PROMPT_VERSION, extractDocument, type ExtractionRecord } from "./extract";
import type { Effort } from "./llm";
import { DEFAULT_MODEL } from "./llm";
import { exhibitKey, readManifest } from "./manifest";
import { filingStore } from "./store";
import { crossValidate, statusOf, validateObservation, type ValidatedObservation } from "./validate";

export const extractionKey = (ticker: string, file: string) => `${ticker}/extractions/${file}.json`;

export interface ExtractOptions {
  model?: string;
  effort?: Effort;
  force?: boolean;
  concurrency?: number;
  /** Only these accessions (default: all in the manifest). */
  accessions?: string[];
  log?: (line: string) => void;
}

export interface CompanyExtraction {
  records: ExtractionRecord[];
  failures: { file: string; error: string }[];
  fresh: number; // documents sent to the model this run (the rest came from cache)
}

export async function extractCompany(ticker: string, opts: ExtractOptions = {}): Promise<CompanyExtraction> {
  const company = getCompany(ticker);
  const catalog = readCatalog(ticker);
  const store = filingStore();
  const model = opts.model ?? DEFAULT_MODEL;
  const effort = opts.effort ?? "medium";
  const log = opts.log ?? (() => {});

  const jobs = (await readManifest(store, ticker))
    .filter((f) => !opts.accessions || opts.accessions.includes(f.accession))
    .flatMap((filing) => filing.exhibits.map((exhibit) => ({ filing, exhibit })));

  const records: ExtractionRecord[] = [];
  const failures: CompanyExtraction["failures"] = [];
  let fresh = 0;

  const runOne = async ({ filing, exhibit }: (typeof jobs)[number]) => {
    const key = extractionKey(ticker, exhibit.file);
    const cached = await store.get(key);
    if (cached && !opts.force) {
      const rec = JSON.parse(cached) as ExtractionRecord;
      const current =
        rec.prompt_version === EXTRACT_PROMPT_VERSION &&
        rec.text_sha256 === exhibit.textSha256 &&
        rec.effort === effort &&
        (rec.model === model || rec.model.startsWith(model));
      if (current) { records.push(rec); return; }
    }
    const markdown = await store.get(exhibitKey(ticker, exhibit.file, "md"));
    if (markdown === null) { failures.push({ file: exhibit.file, error: "no cleaned text; run kpi:fetch" }); return; }
    try {
      const rec = await extractDocument({ company, catalog, filing, exhibit, markdown, model, effort });
      await store.put(key, JSON.stringify(rec, null, 2) + "\n");
      records.push(rec);
      fresh++;
      log(`  ${filing.filingDate} ${exhibit.file}: ${rec.result.observations.length} obs, in ${rec.usage.input} (cache ${rec.usage.cache_read}) out ${rec.usage.output}`);
    } catch (e) {
      failures.push({ file: exhibit.file, error: String((e as Error).message ?? e) });
      log(`  ! ${exhibit.file}: ${(e as Error).message}`);
    }
  };

  // Small worker pool: a few documents in flight at once.
  const queue = [...jobs];
  await Promise.all(
    Array.from({ length: opts.concurrency ?? 4 }, async () => {
      for (let job = queue.shift(); job; job = queue.shift()) await runOne(job);
    }),
  );

  records.sort((a, b) => a.filing_date.localeCompare(b.filing_date) || a.file.localeCompare(b.file));
  return { records, failures, fresh };
}

/** Every cached extraction for a company, without calling the model. */
export async function loadCachedExtractions(ticker: string): Promise<ExtractionRecord[]> {
  const store = filingStore();
  const keys = (await store.list(`${ticker}/extractions/`)).filter((k) => k.endsWith(".json"));
  const records: ExtractionRecord[] = [];
  for (const k of keys) {
    const body = await store.get(k);
    if (body) records.push(JSON.parse(body) as ExtractionRecord);
  }
  return records.sort((a, b) => a.filing_date.localeCompare(b.filing_date) || a.file.localeCompare(b.file));
}

/** Validate every observation against its own document, then across documents. */
export async function validateCompany(ticker: string, records: ExtractionRecord[]): Promise<ValidatedObservation[]> {
  const company = getCompany(ticker);
  const catalog = readCatalog(ticker);
  const store = filingStore();
  const out: ValidatedObservation[] = [];
  for (const rec of records) {
    const document = (await store.get(exhibitKey(ticker, rec.file, "md"))) ?? "";
    for (const o of rec.result.observations) {
      const checks = validateObservation(o, { document, catalog, fiscalYearEndMonth: company.fiscalYearEndMonth, filingDate: rec.filing_date });
      out.push({
        ...o,
        status: statusOf(checks),
        checks,
        source: { accession: rec.accession, exhibit: rec.exhibit, file: rec.file, filing_date: rec.filing_date, url: rec.url },
      });
    }
  }
  crossValidate(out);
  return out;
}
