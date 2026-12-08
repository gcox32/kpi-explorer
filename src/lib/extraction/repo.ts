/**
 * Data access for the pipeline (Postgres, schema `kpi`). Raw HTML stays in the
 * object store (see store.ts); everything else is here.
 */
import { createHash } from "node:crypto";
import type { KpiDefinition } from "./catalog";
import type { ExtractionCompany } from "./companies";
import { db } from "./db";
import type { Extraction, Observation } from "./extract";
import type { Check, Status } from "./validate";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------------------
// Companies, filings, exhibits, texts

export async function upsertCompany(c: ExtractionCompany) {
  await db()`
    insert into companies (ticker, cik, name, release_forms, fiscal_year_end_month)
    values (${c.ticker}, ${c.cik}, ${c.name}, ${c.releaseForms}, ${c.fiscalYearEndMonth})
    on conflict (ticker) do update set name = excluded.name, release_forms = excluded.release_forms,
      fiscal_year_end_month = excluded.fiscal_year_end_month`;
}

const companyCols = (sql: ReturnType<typeof db>) => sql`
  c.ticker, c.cik, c.name, c.release_forms as "releaseForms", c.fiscal_year_end_month as "fiscalYearEndMonth"`;

/** Every company in the pipeline, by ticker. */
export async function listCompanies(): Promise<ExtractionCompany[]> {
  const sql = db();
  return sql<ExtractionCompany[]>`select ${companyCols(sql)} from companies c order by c.ticker`;
}

/** Companies with an active catalog: the ones whose KPIs can be published. */
export async function listCatalogedCompanies(): Promise<ExtractionCompany[]> {
  const sql = db();
  return sql<ExtractionCompany[]>`
    select ${companyCols(sql)} from companies c
    where exists (select 1 from catalogs k where k.ticker = c.ticker and k.status = 'active')
    order by c.ticker`;
}

export async function findCompany(ticker: string): Promise<ExtractionCompany | null> {
  const sql = db();
  const [row] = await sql<ExtractionCompany[]>`select ${companyCols(sql)} from companies c where c.ticker = ${ticker.toUpperCase()}`;
  return row ?? null;
}

/**
 * Remove a company and everything derived from it. Extraction runs reference catalogs
 * without a cascade, so they go first; the rest cascades from companies.
 */
export async function deleteCompany(ticker: string): Promise<boolean> {
  return db().begin(async (tx) => {
    await tx`delete from extraction_runs where catalog_ticker = ${ticker}`;
    const rows = await tx`delete from companies where ticker = ${ticker} returning ticker`;
    return rows.length > 0;
  });
}

export interface TextRef { id: number; converter: string; sha256: string }

export interface ExhibitRow {
  id: number;
  accession: string;
  type: string;
  name: string;
  description: string;
  url: string;
  rawKey: string | null;
  /** Latest cleaned text, if any. */
  text: TextRef | null;
}

export interface FilingRow {
  accession: string;
  ticker: string;
  form: string;
  filingDate: string;
  reportDate: string | null;
  items: string[];
  fiscalPeriodEnd: string;
  filingUrl: string;
  exhibits: ExhibitRow[];
}

export async function upsertFiling(f: Omit<FilingRow, "exhibits">) {
  await db()`
    insert into filings (accession, ticker, form, filing_date, report_date, items, fiscal_period_end, filing_url)
    values (${f.accession}, ${f.ticker}, ${f.form}, ${f.filingDate}, ${f.reportDate}, ${f.items}, ${f.fiscalPeriodEnd}, ${f.filingUrl})
    on conflict (accession) do nothing`;
}

export async function upsertExhibit(x: Omit<ExhibitRow, "id" | "text">): Promise<number> {
  const [row] = await db()<{ id: number }[]>`
    insert into exhibits (accession, type, name, description, url, raw_key)
    values (${x.accession}, ${x.type}, ${x.name}, ${x.description}, ${x.url}, ${x.rawKey})
    on conflict (accession, type) do update set raw_key = coalesce(excluded.raw_key, exhibits.raw_key)
    returning id`;
  return Number(row.id);
}

/** Store cleaned text; a no-op returning the existing row if this exact text was already stored. */
export async function saveDocumentText(exhibitId: number, converter: string, markdown: string): Promise<TextRef> {
  const hash = sha256(markdown);
  const sql = db();
  const [row] = await sql<{ id: number }[]>`
    insert into document_texts (exhibit_id, converter, sha256, markdown)
    values (${exhibitId}, ${converter}, ${hash}, ${markdown})
    on conflict (exhibit_id, converter, sha256) do nothing
    returning id`;
  const id = row?.id ?? (await sql<{ id: number }[]>`
    select id from document_texts where exhibit_id = ${exhibitId} and converter = ${converter} and sha256 = ${hash}`)[0].id;
  return { id: Number(id), converter, sha256: hash };
}

export async function getDocumentText(id: number): Promise<string> {
  const [row] = await db()<{ markdown: string }[]>`select markdown from document_texts where id = ${id}`;
  if (!row) throw new Error(`document_text ${id} not found`);
  return row.markdown;
}

export async function getFilings(ticker: string, opts: { accessions?: string[] } = {}): Promise<FilingRow[]> {
  const sql = db();
  const filings = await sql<Omit<FilingRow, "exhibits">[]>`
    select accession, ticker, form, filing_date as "filingDate", report_date as "reportDate", items,
           fiscal_period_end as "fiscalPeriodEnd", filing_url as "filingUrl"
    from filings
    where ticker = ${ticker} ${opts.accessions ? sql`and accession in ${sql(opts.accessions)}` : sql``}
    order by filing_date, accession`;
  if (!filings.length) return [];
  const exhibits = await sql<(Omit<ExhibitRow, "text"> & { textId: number | null; converter: string | null; sha256: string | null })[]>`
    select e.id, e.accession, e.type, e.name, e.description, e.url, e.raw_key as "rawKey",
           t.id as "textId", t.converter, t.sha256
    from exhibits e
    left join lateral (
      select id, converter, sha256 from document_texts where exhibit_id = e.id order by id desc limit 1
    ) t on true
    where e.accession in ${sql(filings.map((f) => f.accession))}
    order by e.accession, e.type`;
  return filings.map((f) => ({
    ...f,
    exhibits: exhibits
      .filter((x) => x.accession === f.accession)
      .map(({ textId, converter, sha256, ...x }) => ({
        ...x,
        id: Number(x.id),
        text: textId ? { id: Number(textId), converter: converter!, sha256: sha256! } : null,
      })),
  }));
}

// ---------------------------------------------------------------------------
// Catalogs

export interface CatalogRow {
  ticker: string;
  version: number;
  status: "proposed" | "active" | "superseded" | "rejected";
  kpis: KpiDefinition[];
  source: string;
  notes: unknown;
  createdAt: string;
}

const catalogCols = (sql: ReturnType<typeof db>) =>
  sql`ticker, version, status, kpis, source, notes, created_at as "createdAt"`;

export async function getActiveCatalog(ticker: string): Promise<CatalogRow | null> {
  const sql = db();
  const [row] = await sql<CatalogRow[]>`select ${catalogCols(sql)} from catalogs where ticker = ${ticker} and status = 'active'`;
  return row ?? null;
}

export async function getLatestCatalog(ticker: string, status: CatalogRow["status"]): Promise<CatalogRow | null> {
  const sql = db();
  const [row] = await sql<CatalogRow[]>`
    select ${catalogCols(sql)} from catalogs where ticker = ${ticker} and status = ${status} order by version desc limit 1`;
  return row ?? null;
}

/** Add a catalog version. Saving one as active supersedes the previous active version. */
export async function saveCatalog(
  ticker: string,
  kpis: KpiDefinition[],
  status: "proposed" | "active",
  source: string,
  notes?: unknown,
): Promise<number> {
  return db().begin(async (tx) => {
    const [{ next }] = await tx<{ next: number }[]>`
      select coalesce(max(version), 0) + 1 as next from catalogs where ticker = ${ticker}`;
    if (status === "active") await tx`update catalogs set status = 'superseded' where ticker = ${ticker} and status = 'active'`;
    await tx`
      insert into catalogs (ticker, version, status, kpis, source, notes)
      values (${ticker}, ${next}, ${status}, ${tx.json(kpis as never)}, ${source}, ${notes === undefined ? null : tx.json(notes as never)})`;
    return Number(next);
  });
}

// ---------------------------------------------------------------------------
// Extraction runs + observations

export interface RunRow {
  id: number;
  exhibitId: number;
  documentTextId: number;
  catalogVersion: number;
  promptVersion: string;
  model: string;
  effort: string;
  status: "succeeded" | "failed";
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  notFound: string[];
  otherKpisSeen: string[];
  createdAt: string;
}

export interface NewRun {
  exhibitId: number;
  documentTextId: number;
  ticker: string;
  catalogVersion: number;
  promptVersion: string;
  model: string;
  effort: string;
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  result?: Extraction;
  error?: string;
}

/** Persist a run and its observations (status pending validation = needs_review until validated). */
export async function insertRun(r: NewRun): Promise<number> {
  return db().begin(async (tx) => {
    const [{ id }] = await tx<{ id: number }[]>`
      insert into extraction_runs (exhibit_id, document_text_id, catalog_ticker, catalog_version, prompt_version, model, effort,
        status, error, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, not_found, other_kpis_seen)
      values (${r.exhibitId}, ${r.documentTextId}, ${r.ticker}, ${r.catalogVersion}, ${r.promptVersion}, ${r.model}, ${r.effort},
        ${r.error ? "failed" : "succeeded"}, ${r.error ?? null},
        ${r.usage?.input ?? 0}, ${r.usage?.output ?? 0}, ${r.usage?.cacheRead ?? 0}, ${r.usage?.cacheWrite ?? 0},
        ${r.result?.not_found ?? []}, ${r.result?.other_kpis_seen ?? []})
      returning id`;
    const obs = r.result?.observations ?? [];
    if (obs.length) {
      await tx`insert into observations ${tx(
        obs.map((o) => ({
          run_id: id,
          ticker: r.ticker,
          kpi_id: o.kpi_id,
          segment: o.segment,
          period_end: o.period_end,
          period_label: o.period_label,
          value_as_written: o.value_as_written,
          scale: o.scale,
          value: o.value,
          approximate: o.approximate,
          quote: o.quote,
          status: "needs_review",
        })),
      )}`;
      // Carry human reviews forward: a re-extraction of the same exhibit that reads the same
      // value for the same KPI/segment/period inherits the latest review of the earlier observation.
      await tx`
        insert into reviews (observation_id, decision, corrected_value, note, reviewer)
        select distinct on (n.id) n.id, v.decision, v.corrected_value, v.note, v.reviewer
        from observations n
        join observations o
          on o.ticker = n.ticker and o.kpi_id = n.kpi_id and o.segment is not distinct from n.segment
         and o.period_end = n.period_end and o.value = n.value and o.run_id <> n.run_id
        join extraction_runs pr on pr.id = o.run_id and pr.exhibit_id = ${r.exhibitId}
        join lateral (
          select decision, corrected_value, note, reviewer, created_at from reviews
          where observation_id = o.id order by created_at desc, id desc limit 1
        ) v on true
        where n.run_id = ${id}
        order by n.id, v.created_at desc`;
    }
    return Number(id);
  });
}

export type ReviewDecision = "approve" | "reject" | "correct";

export async function insertReview(r: {
  observationId: number;
  decision: ReviewDecision;
  correctedValue?: number | null;
  note?: string | null;
  reviewer: string;
}) {
  await db()`
    insert into reviews (observation_id, decision, corrected_value, note, reviewer)
    values (${r.observationId}, ${r.decision}, ${r.decision === "correct" ? r.correctedValue ?? null : null},
            ${r.note || null}, ${r.reviewer})`;
}

/** Which company and exhibit an observation belongs to (for authorization and refresh). */
export async function getObservationOwner(id: number): Promise<{ ticker: string; exhibitId: number } | null> {
  const [row] = await db()<{ ticker: string; exhibitId: number }[]>`
    select o.ticker, r.exhibit_id as "exhibitId" from observations o join extraction_runs r on r.id = o.run_id where o.id = ${id}`;
  return row ? { ticker: row.ticker, exhibitId: Number(row.exhibitId) } : null;
}

const runCols = (sql: ReturnType<typeof db>) => sql`
  r.id, r.exhibit_id as "exhibitId", r.document_text_id as "documentTextId", r.catalog_version as "catalogVersion",
  r.prompt_version as "promptVersion", r.model, r.effort, r.status, r.error,
  r.input_tokens as "inputTokens", r.output_tokens as "outputTokens", r.cache_read_tokens as "cacheReadTokens",
  r.cache_write_tokens as "cacheWriteTokens", r.not_found as "notFound", r.other_kpis_seen as "otherKpisSeen",
  r.created_at as "createdAt"`;

/** The latest run per exhibit for a company (any status, or only successful ones). */
export async function getLatestRuns(ticker: string, opts: { succeededOnly?: boolean } = {}): Promise<RunRow[]> {
  const sql = db();
  const rows = await sql<RunRow[]>`
    select distinct on (r.exhibit_id) ${runCols(sql)}
    from extraction_runs r
    join exhibits e on e.id = r.exhibit_id
    join filings f on f.accession = e.accession
    where f.ticker = ${ticker} ${opts.succeededOnly ? sql`and r.status = 'succeeded'` : sql``}
    order by r.exhibit_id, r.created_at desc, r.id desc`;
  return rows.map((r) => ({ ...r, id: Number(r.id), exhibitId: Number(r.exhibitId), documentTextId: Number(r.documentTextId) }));
}

export interface ObservationRow extends Observation {
  id: number;
  runId: number;
  status: Status;
  checks: Check[];
  /** Latest human decision, if any. */
  review: { decision: "approve" | "reject" | "correct"; correctedValue: number | null; note: string | null; reviewer: string; createdAt: string } | null;
}

export async function getObservations(runIds: number[]): Promise<ObservationRow[]> {
  if (!runIds.length) return [];
  const sql = db();
  const rows = await sql<(Omit<ObservationRow, "review"> & { review: ObservationRow["review"] })[]>`
    select o.id, o.run_id as "runId", o.kpi_id, o.segment, o.period_end, o.period_label, o.value_as_written, o.scale,
           o.value, o.approximate, o.quote, o.status, o.checks,
           (select json_build_object('decision', v.decision, 'correctedValue', v.corrected_value, 'note', v.note,
                                     'reviewer', v.reviewer, 'createdAt', v.created_at)
              from reviews v where v.observation_id = o.id order by v.created_at desc, v.id desc limit 1) as review
    from observations o
    where o.run_id in ${sql(runIds)}
    order by o.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), runId: Number(r.runId) }));
}

export async function saveValidation(rows: { id: number; status: Status; checks: Check[] }[]) {
  if (!rows.length) return;
  // One statement: unnest parallel arrays (a remote DB makes per-row round trips slow).
  await db()`
    update observations o
    set status = v.status, checks = v.checks::jsonb, validated_at = now()
    from (
      select unnest(${rows.map((r) => r.id)}::bigint[]) as id,
             unnest(${rows.map((r) => r.status)}::text[]) as status,
             unnest(${rows.map((r) => JSON.stringify(r.checks))}::text[]) as checks
    ) v
    where o.id = v.id`;
}
