import type { KpiPoint, KpiSeries } from "./types";

type Fmt = Pick<KpiSeries, "unit" | "currency">;

/** Compact value for tiles/axes: 3.5B, $12.9M, 36.0%. */
export function formatValue(v: number, s: Fmt, opts: { compact?: boolean } = {}): string {
  const compact = opts.compact ?? true;
  switch (s.unit) {
    case "percent":
      return `${(v * 100).toFixed(1)}%`;
    case "ratio":
      return v.toFixed(2);
    case "currency":
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: s.currency ?? "USD",
        notation: compact && Math.abs(v) >= 10_000 ? "compact" : "standard",
        maximumFractionDigits: Number.isInteger(v) && Math.abs(v) < 10_000 ? 0 : Math.abs(v) < 1000 ? 2 : 1,
      }).format(v);
    default:
      return new Intl.NumberFormat("en-US", {
        notation: compact && Math.abs(v) >= 10_000 ? "compact" : "standard",
        maximumFractionDigits: 1,
      }).format(v);
  }
}

/** "Sep '26" — label by period-end month; fiscal calendars differ between companies. */
export function formatPeriod(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const m = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${m} '${String(d.getUTCFullYear()).slice(2)}`;
}

export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export interface Delta {
  label: string; // "vs prior year"
  change: number; // relative change, or absolute (pp) for percent units
  text: string; // "+12.3%" or "+1.2 pp"
}

/**
 * Prefer year-over-year (avoids seasonality); fall back to prior period.
 * Percent-unit KPIs report a percentage-point difference.
 */
export function computeDelta(s: KpiSeries): Delta | null {
  const pts = s.points;
  const last = pts.at(-1);
  if (!last) return null;
  const target = new Date(`${last.periodEnd}T00:00:00Z`);
  target.setUTCFullYear(target.getUTCFullYear() - 1);
  const yoy = pts.find((p) => Math.abs(Date.parse(p.periodEnd) - target.getTime()) < 20 * 86_400_000);
  const base: KpiPoint | undefined = yoy ?? pts.at(-2);
  if (!base) return null;
  const label = yoy ? "vs prior year" : "vs prior period";
  if (s.unit === "percent") {
    const pp = (last.value - base.value) * 100;
    return { label, change: pp, text: `${pp >= 0 ? "+" : ""}${pp.toFixed(1)} pp` };
  }
  if (base.value === 0) return null;
  const change = (last.value - base.value) / Math.abs(base.value);
  return { label, change, text: `${change >= 0 ? "+" : ""}${(change * 100).toFixed(1)}%` };
}
