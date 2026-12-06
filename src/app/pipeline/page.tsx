import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Counts } from "@/components/pipeline";
import { getAllStatuses } from "@/lib/extraction/status";
import { formatDate } from "@/lib/format";

export const metadata = { title: "Pipeline" };

export default function PipelinePage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Extraction pipeline</h1>
        <p className="mt-1 text-sm text-muted">
          Filings fetched from EDGAR, KPI catalogs, model extractions and validation status, per company.
        </p>
      </div>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-xl border border-border bg-surface" />}>
        <Overview />
      </Suspense>
    </div>
  );
}

async function Overview() {
  await connection(); // live pipeline state: read on every request
  const statuses = await getAllStatuses();

  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Company</th>
            <th className="px-4 py-2 font-medium">Filings</th>
            <th className="px-4 py-2 font-medium">Catalog</th>
            <th className="px-4 py-2 font-medium">Extracted</th>
            <th className="px-4 py-2 font-medium">Points</th>
            <th className="px-4 py-2 font-medium">Observations</th>
            <th className="px-4 py-2 font-medium">Ground truth</th>
          </tr>
        </thead>
        <tbody>
          {statuses.map((s) => {
            const current = s.exhibits.filter((e) => e.state === "current").length;
            const stale = s.exhibits.filter((e) => e.state === "stale" || e.state === "failed").length;
            const latest = s.filings.at(-1);
            return (
              <tr key={s.company.ticker} className="border-b border-border last:border-0">
                <td className="px-4 py-3">
                  <Link href={`/pipeline/${s.company.ticker}`} className="font-medium hover:underline">
                    {s.company.ticker}
                  </Link>
                  <div className="text-xs text-muted">{s.company.name}</div>
                </td>
                <td className="px-4 py-3 tabular-nums">
                  {s.filings.length}
                  {latest && <div className="text-xs text-muted">latest {formatDate(latest.filingDate)}</div>}
                </td>
                <td className="px-4 py-3">
                  {s.catalog ? (
                    `${s.catalog.kpis.length} KPIs`
                  ) : (
                    <span className="text-muted">{s.proposedCatalog ? "proposed, unreviewed" : "none"}</span>
                  )}
                </td>
                <td className="px-4 py-3 tabular-nums">
                  {s.catalog ? (
                    <>
                      {current}/{s.exhibits.length}
                      {stale > 0 && <span className="ml-2 text-xs text-sample-fg">{stale} stale/failed</span>}
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="px-4 py-3 tabular-nums">{s.counts.points || <span className="text-muted">—</span>}</td>
                <td className="px-4 py-3">{s.observations.length ? <Counts {...s.counts} /> : <span className="text-muted">—</span>}</td>
                <td className="px-4 py-3 text-xs tabular-nums">
                  {s.groundTruth ? (
                    <>
                      {s.groundTruth.labels.length} labels
                      <div className="text-muted">{s.groundTruth.labels.filter((l) => l.reviewed).length} human-reviewed</div>
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
