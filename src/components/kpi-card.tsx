"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { computeDelta, formatDate, formatPeriod, formatValue } from "@/lib/format";
import type { KpiPoint, KpiSeries } from "@/lib/types";

const chartStyle = { width: "100%", height: "100%" };
const axisTick = { fill: "var(--text-secondary)", fontSize: 11 };

interface TooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: unknown }>;
  series: KpiSeries;
}

function ChartTooltip({ active, payload, series }: TooltipProps) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload as KpiPoint | undefined;
  if (!p) return null;
  return (
    <div className="rounded-md border border-border bg-surface px-3 py-2 text-xs shadow-md">
      <div className="text-sm font-semibold text-fg">{formatValue(p.value, series, { compact: false })}</div>
      <div className="text-muted">
        {p.periodStart ? `${formatDate(p.periodStart)} – ` : "As of "}
        {formatDate(p.periodEnd)}
      </div>
      {p.derived && <div className="mt-1 text-muted">Derived (FY − Q1–Q3)</div>}
    </div>
  );
}

export function KpiCard({ series }: { series: KpiSeries }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const last = series.points.at(-1)!;
  const delta = computeDelta(series);
  const data = series.points.map((p) => ({
    ...p,
    label: series.frequency === "annual" ? `FY${p.periodEnd.slice(2, 4)}` : formatPeriod(p.periodEnd),
  }));
  const yFmt = (v: number) => formatValue(v, series);

  return (
    <article className="flex flex-col rounded-xl border border-border bg-surface p-4">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-fg" title={series.description}>
            {series.name}
          </h3>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl font-semibold text-fg">{formatValue(last.value, series)}</span>
            {delta && (
              <span className={`text-xs font-medium ${delta.change >= 0 ? "text-good" : "text-bad"}`}>
                <span aria-hidden>{delta.change >= 0 ? "▲" : "▼"}</span> {delta.text}{" "}
                <span className="font-normal text-muted">{delta.label}</span>
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {series.kind === "flow" ? (series.frequency === "annual" ? "Fiscal year ended" : "Quarter ended") : "As of"} {formatDate(last.periodEnd)}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {series.provenance.isSample && (
            <span
              className="rounded bg-sample-bg px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-sample-fg uppercase"
              title={series.provenance.note}
            >
              Sample data
            </span>
          )}
          <div className="flex overflow-hidden rounded-md border border-border text-[11px]" role="group" aria-label="View">
            {(["chart", "table"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={`px-2 py-0.5 capitalize ${view === v ? "bg-background font-medium text-fg" : "text-muted"}`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="mt-4 h-48">
        {view === "chart" ? (
          series.kind === "flow" ? (
              <BarChart responsive style={chartStyle} data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={16} />
                <YAxis tick={axisTick} tickLine={false} axisLine={false} width={56} tickFormatter={yFmt} />
                <Tooltip cursor={{ fill: "var(--grid)", opacity: 0.6 }} content={({ active, payload }) => <ChartTooltip active={active} payload={payload} series={series} />} />
                <Bar dataKey="value" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            ) : (
              <LineChart responsive style={chartStyle} data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--grid)" />
                <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={16} />
                <YAxis tick={axisTick} tickLine={false} axisLine={false} width={56} tickFormatter={yFmt} domain={["auto", "auto"]} />
                <Tooltip cursor={{ stroke: "var(--text-secondary)", strokeWidth: 1 }} content={({ active, payload }) => <ChartTooltip active={active} payload={payload} series={series} />} />
                <Line
                  dataKey="value"
                  stroke="var(--series-1)"
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </LineChart>
            )
        ) : (
          <div className="h-full overflow-auto">
            <table className="w-full text-xs tabular-nums">
              <thead className="sticky top-0 bg-surface text-muted">
                <tr>
                  <th className="py-1 text-left font-medium">Period end</th>
                  <th className="py-1 text-right font-medium">Value</th>
                  <th className="py-1 pl-3 text-left font-medium">Source</th>
                </tr>
              </thead>
              <tbody>
                {[...series.points].reverse().map((p) => (
                  <tr key={`${p.periodStart}-${p.periodEnd}`} className="border-t border-border">
                    <td className="py-1">{formatDate(p.periodEnd)}</td>
                    <td className="py-1 text-right">
                      {formatValue(p.value, series, { compact: false })}
                      {p.derived && <span className="text-muted">*</span>}
                    </td>
                    <td className="truncate py-1 pl-3 text-muted">
                      {p.source?.url ? (
                        <a href={p.source.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                          {p.source.label}
                        </a>
                      ) : (
                        p.source?.label
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <footer className="mt-3 flex items-center justify-between gap-2 text-[11px] text-muted">
        <span>
          Source: {series.provenance.providerLabel}
          {series.provenance.note && !series.provenance.isSample ? ` · ${series.provenance.note}` : ""}
        </span>
        {last.source?.url && (
          <a href={last.source.url} target="_blank" rel="noreferrer" className="shrink-0 hover:underline">
            Latest filing ↗
          </a>
        )}
      </footer>
    </article>
  );
}
