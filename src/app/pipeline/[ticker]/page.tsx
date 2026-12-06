import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Counts, ObservationEvidence, StateLabel, StatusBadge } from "@/components/pipeline";
import { PipelineButton, ReviewControls } from "@/components/pipeline-actions";
import type { KpiDefinition } from "@/lib/extraction/catalog";
import { pipelineWritesEnabled } from "@/lib/extraction/permissions";
import {
  effectiveStatus,
  effectiveValue,
  getCompanyStatus,
  type CompanyStatus,
  type SeriesPoint,
} from "@/lib/extraction/status";
import { formatDate, formatPeriod, formatValue } from "@/lib/format";

export async function generateMetadata({ params }: PageProps<"/pipeline/[ticker]">) {
  const { ticker } = await params;
  return { title: `${ticker.toUpperCase()} · Pipeline` };
}

export default function CompanyPipelinePage({ params }: PageProps<"/pipeline/[ticker]">) {
  return (
    <Suspense fallback={<div className="h-96 animate-pulse rounded-xl border border-border bg-surface" />}>
      <CompanyPipeline params={params} />
    </Suspense>
  );
}

async function CompanyPipeline({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker } = await params;
  await connection();
  const s = await getCompanyStatus(decodeURIComponent(ticker));
  if (!s) notFound();

  const canWrite = pipelineWritesEnabled();
  const queue = s.observations.filter((o) => o.status !== "verified" && !o.review);
  const reviewed = s.observations.filter((o) => o.review);
  const outstanding = s.exhibits.filter((e) => e.state !== "current").length;
  return (
    <div className="space-y-10">
      <div>
        <Link href="/pipeline" className="text-xs text-muted hover:underline">
          ← Pipeline
        </Link>
        <div className="mt-1 flex flex-wrap items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{s.company.name}</h1>
          <span className="font-mono text-sm text-muted">{s.company.ticker}</span>
          <Link href={`/company/${s.company.ticker}`} className="text-xs text-muted hover:underline">
            company page →
          </Link>
        </div>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span>{s.filings.length} filings</span>
          <span>{s.catalog ? `catalog v${s.catalog.version} · ${s.catalog.kpis.length} KPIs` : "no active catalog"}</span>
          <span>{s.counts.points} resolved points</span>
          <Counts {...s.counts} />
          {s.cost.input > 0 && (
            <span title="Tokens across all cached extractions">
              tokens in {s.cost.input.toLocaleString()} · out {s.cost.output.toLocaleString()} · cache-read{" "}
              {s.cost.cacheRead.toLocaleString()}
            </span>
          )}
        </p>
        {canWrite && s.catalog && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <PipelineButton
              action="extractOutstanding"
              fields={{ ticker: s.company.ticker }}
              label={outstanding ? `Extract ${outstanding} outstanding` : "Extract outstanding"}
              pendingLabel="Extracting… (can take minutes)"
              title="Calls the model for every exhibit that is missing, stale or failed. Current extractions are kept."
            />
            <PipelineButton
              action="revalidate"
              fields={{ ticker: s.company.ticker }}
              label="Re-validate"
              pendingLabel="Validating…"
              title="Re-run the deterministic checks over stored extractions. No model calls."
            />
          </div>
        )}
      </div>

      {!s.catalog && (
        <p className="rounded-lg bg-sample-bg p-3 text-sm text-sample-fg">
          No active catalog yet.{" "}
          {s.proposedCatalog
            ? `v${s.proposedCatalog.version} was proposed: review data/catalog/${s.company.ticker}.proposed.json, save it as ${s.company.ticker}.json, then run npm run kpi:catalog -- activate ${s.company.ticker}.`
            : `Run npm run kpi:catalog -- propose ${s.company.ticker}.`}
        </p>
      )}

      <Section title="Review queue" subtitle="Observations a person should check before they are shown as reported figures.">
        {queue.length === 0 ? (
          <Empty>{s.observations.length ? "Nothing to review." : "No observations yet."}</Empty>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {queue.map((o) => (
              <li key={o.id} className="grid gap-3 p-4 md:grid-cols-[14rem_1fr]">
                <div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={o.status} />
                    <span className="text-xs text-muted">{formatPeriod(o.period_end)}</span>
                  </div>
                  <div className="mt-1 text-sm font-medium">{kpiName(s, o.kpi_id)}</div>
                  <div className="text-lg tabular-nums">{fmt(s, o.kpi_id, o.value)}</div>
                </div>
                <div className="space-y-3">
                  <ObservationEvidence o={o} />
                  {canWrite && <ReviewControls observationId={o.id} reviewed={false} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {reviewed.length > 0 && (
        <Section title="Reviewed" subtitle="Human decisions. They override validation, and carry over when a re-extraction reads the same value.">
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {reviewed.map((o) => (
              <li key={o.id} className="grid gap-3 p-4 md:grid-cols-[14rem_1fr]">
                <div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={effectiveStatus(o)} />
                    <span className="text-xs text-muted">{formatPeriod(o.period_end)}</span>
                  </div>
                  <div className="mt-1 text-sm font-medium">{kpiName(s, o.kpi_id)}</div>
                  <div className="text-lg tabular-nums">{fmt(s, o.kpi_id, effectiveValue(o))}</div>
                </div>
                <ObservationEvidence o={o} />
              </li>
            ))}
          </ul>
        </Section>
      )}

      {s.catalog && (
        <Section title="KPI series" subtitle="One point per quarter; the latest non-rejected filing wins. Expand a row for its evidence.">
          <div className="space-y-6">
            {s.catalog.kpis.map((k) => (
              <KpiSeriesTable key={k.id} s={s} kpi={k} points={s.points.filter((p) => p.kpiId === k.id)} canWrite={canWrite} />
            ))}
          </div>
        </Section>
      )}

      <Section title="Filings" subtitle="Earnings-release exhibits and their extraction state.">
        <div className="overflow-x-auto rounded-xl border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-border text-left text-xs text-muted">
              <tr>
                <th className="px-3 py-2 font-medium">Filed</th>
                <th className="px-3 py-2 font-medium">Quarter</th>
                <th className="px-3 py-2 font-medium">Form</th>
                <th className="px-3 py-2 font-medium">Exhibit</th>
                <th className="px-3 py-2 font-medium">Extraction</th>
                <th className="px-3 py-2 font-medium">Obs</th>
                <th className="px-3 py-2 font-medium">Not found</th>
                <th className="px-3 py-2 font-medium">Model</th>
                {canWrite && <th className="px-3 py-2 font-medium" />}
              </tr>
            </thead>
            <tbody>
              {s.exhibits.map((e, i) => (
                <tr key={e.exhibit.id} className="border-b border-border last:border-0">
                  <td className="px-3 py-2 whitespace-nowrap">{formatDate(e.filing.filingDate)}</td>
                  <td className="px-3 py-2 text-muted">{formatPeriod(e.filing.fiscalPeriodEnd)}</td>
                  <td className="px-3 py-2 text-muted">{e.filing.form}</td>
                  <td className="px-3 py-2">
                    <a className="hover:underline" href={e.exhibit.url} target="_blank" rel="noreferrer">
                      {e.exhibit.type} ↗
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <StateLabel state={e.state} reason={e.reason} />
                  </td>
                  <td className="px-3 py-2 tabular-nums">{e.run?.status === "succeeded" ? e.observationCount : "—"}</td>
                  <td className="px-3 py-2 text-xs text-muted">{e.run?.notFound.join(", ") || "—"}</td>
                  <td className="px-3 py-2 text-xs text-muted">
                    {e.run ? `${e.run.model} · ${e.run.effort} · catalog v${e.run.catalogVersion}` : "—"}
                  </td>
                  {canWrite && (
                    <td className="px-3 py-2 whitespace-nowrap">
                      {/* One button per filing: re-runs all of its exhibits. */}
                      {s.catalog && s.exhibits[i - 1]?.filing.accession !== e.filing.accession && (
                        <PipelineButton
                          action="rerunFiling"
                          fields={{ ticker: s.company.ticker, accession: e.filing.accession }}
                          label="Re-run"
                          pendingLabel="Running…"
                          title="Extract this filing again with the active catalog (one model call per exhibit)."
                        />
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {s.catalogSuggestions.length > 0 && (
        <Section title="Catalog suggestions" subtitle="Recurring metrics the model saw that the catalog doesn't cover.">
          <ul className="flex flex-wrap gap-2">
            {s.catalogSuggestions.map((x) => (
              <li key={x.name} className="rounded-full border border-border bg-surface px-3 py-1 text-xs">
                {x.name} <span className="text-muted">· {x.filings} filing{x.filings === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function KpiSeriesTable({
  s,
  kpi,
  points,
  canWrite,
}: {
  s: CompanyStatus;
  kpi: KpiDefinition;
  points: SeriesPoint[];
  canWrite: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface">
      <div className="border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="text-sm font-semibold">{kpi.name}</h3>
          <span className="font-mono text-xs text-muted">{kpi.id}</span>
          {kpi.valid_to && <span className="text-xs text-muted">discontinued after {formatPeriod(kpi.valid_to)}</span>}
        </div>
        <p className="mt-0.5 text-xs text-muted">
          {kpi.definition} <span className="italic">Basis: {kpi.basis}</span>
        </p>
      </div>
      {points.length === 0 ? (
        <p className="px-4 py-3 text-xs text-muted">No observations.</p>
      ) : (
        <ul className="divide-y divide-border">
          {points.map((p) => (
            <li key={`${p.segment}|${p.periodEnd}`}>
              <details className="group">
                <summary className="grid cursor-pointer grid-cols-[6rem_8rem_6rem_1fr] items-center gap-3 px-4 py-2 text-sm hover:bg-background">
                  <span className="text-muted">
                    {formatPeriod(p.periodEnd)}
                    {p.segment ? ` · ${p.segment}` : ""}
                  </span>
                  <span className="tabular-nums">{fmt(s, p.kpiId, p.value)}</span>
                  <StatusBadge status={p.status} />
                  <span className="text-xs text-muted">
                    {p.observations.length} source{p.observations.length === 1 ? "" : "s"}
                    {p.agreeing > 0 ? ` · cross-checked by ${p.agreeing}` : ""}
                  </span>
                </summary>
                <div className="space-y-4 px-4 pb-4">
                  {p.observations.map((o) => (
                    <div key={o.id} className="flex gap-3">
                      <StatusBadge status={effectiveStatus(o)} />
                      <div className="min-w-0 flex-1 space-y-2">
                        <ObservationEvidence o={o} />
                        {canWrite && <ReviewControls observationId={o.id} reviewed={!!o.review} />}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mb-4 text-xs text-muted">{subtitle}</p>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">{children}</p>;
}

const kpiName = (s: CompanyStatus, id: string) => s.catalog?.kpis.find((k) => k.id === id)?.name ?? id;

function fmt(s: CompanyStatus, id: string, v: number) {
  const unit = s.catalog?.kpis.find((k) => k.id === id)?.unit ?? "count";
  return formatValue(v, { unit, currency: unit === "currency" ? "USD" : undefined });
}
