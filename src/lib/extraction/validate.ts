/**
 * Deterministic validation of extracted observations (no LLM). See KPI_EXTRACTION_PLAN.md §3.4.
 *
 *   verified      every check passed: safe to auto-accept
 *   needs_review  plausible but a human should look (approximate, odd period, disagreement, outlier)
 *   rejected      provably wrong or unverifiable (quote not in document, number not in quote, bad math)
 */
import type { Catalog } from "./catalog";
import type { Observation } from "./extract";

export type Status = "verified" | "needs_review" | "rejected";

export interface Check {
  rule: string;
  ok: boolean;
  severity: "reject" | "review";
  detail?: string;
}

export interface ValidatedObservation extends Observation {
  id: number;
  status: Status;
  checks: Check[];
  /** Where it came from: set by the caller. */
  source: { accession: string; exhibit: string; filing_date: string; url: string };
}

// ---------------------------------------------------------------------------
// Text normalization: what counts as "the same text" for quote matching.

export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[   ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// Numbers

const SCALE = { units: 1, thousands: 1e3, millions: 1e6, billions: 1e9 } as const;
const WORD_SCALE: [RegExp, keyof typeof SCALE][] = [
  [/\b(billion|bn|B)\b/, "billions"],
  [/\b(million|mm|M)\b/, "millions"],
  [/\b(thousand|K)\b/, "thousands"],
];

export interface ParsedNumber {
  n: number; // as printed, sign applied, before scale / percent
  percent: boolean;
  wordScale: keyof typeof SCALE | null;
  decimals: number;
}

/** "3.64 billion" → 3.64 (billions); "$(1,082)" → -1082; "(2)%" → -2 (percent); "155.0M" → 155.0 (millions). */
const NUMBER_WORDS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
  eleven: "11", twelve: "12", twenty: "20", thirty: "30", fifty: "50", hundred: "100", half: "0.5",
};

export function parseWritten(s: string): ParsedNumber | null {
  // "one billion users" → "1 billion users"
  const t = normalizeText(s).replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|fifty|hundred|half)\b(?=\s+(?:hundred|thousand|million|billion|trillion|percent)\b)/gi, (w) => NUMBER_WORDS[w.toLowerCase()]);
  const m = t.match(/\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const digits = m[0].replace(/,/g, "");
  const before = t.slice(0, m.index);
  const after = t.slice((m.index ?? 0) + m[0].length);
  const negative = /\(\s*\$?\s*$/.test(before) || /-\s*\$?\s*$/.test(before);
  const wordScale = WORD_SCALE.find(([re]) => re.test(after))?.[1] ?? null;
  return { n: (negative ? -1 : 1) * Number(digits), percent: after.includes("%"), wordScale, decimals: (digits.split(".")[1] ?? "").length };
}

/** Half a unit in the last printed digit, in base units: the rounding slack of a printed number. */
export function roundingSlack(o: Pick<Observation, "value_as_written" | "scale">): number {
  const p = parseWritten(o.value_as_written);
  if (!p) return 0;
  const mult = p.percent ? 0.01 : SCALE[p.wordScale ?? o.scale];
  return 0.5 * Math.pow(10, -p.decimals) * mult;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

// ---------------------------------------------------------------------------
// Periods

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

export function isQuarterEnd(iso: string, fiscalYearEndMonth: number): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  const month = d.getUTCMonth() + 1;
  const lastDay = isoDate(new Date(Date.UTC(d.getUTCFullYear(), month, 0)));
  return lastDay === iso && (month - fiscalYearEndMonth + 12) % 3 === 0;
}

// ---------------------------------------------------------------------------
// Per-observation checks

export function validateObservation(
  o: Observation,
  ctx: { document: string; catalog: Catalog; fiscalYearEndMonth: number; filingDate: string },
): Check[] {
  const checks: Check[] = [];
  const add = (rule: string, ok: boolean, severity: Check["severity"], detail?: string) =>
    checks.push({ rule, ok, severity, detail: ok ? undefined : detail });

  const doc = normalizeText(ctx.document);
  const quote = normalizeText(o.quote);
  add("quote_in_document", quote.length >= 8 && doc.includes(quote), "reject", `quote not found verbatim: "${o.quote.slice(0, 120)}"`);
  add("number_in_quote", quote.includes(normalizeText(o.value_as_written)), "reject", `"${o.value_as_written}" not in quote`);

  const kpi = ctx.catalog.kpis.find((k) => k.id === o.kpi_id);
  add("catalog_kpi", !!kpi, "reject", `unknown kpi_id ${o.kpi_id}`);

  const p = parseWritten(o.value_as_written);
  if (!p) add("scale_math", false, "reject", `can't parse "${o.value_as_written}"`);
  else {
    // A scale word in the text ("3.64 billion") is authoritative; the model's `scale` only matters for bare
    // numbers in tables ("4,061" under "In millions").
    const scale = p.wordScale ?? o.scale;
    const expected = p.percent ? p.n / 100 : p.n * SCALE[scale];
    // "decreased by 9%" is printed unsigned; the sign comes from the words around it.
    const signFromWords = close(-expected, o.value) && /\b(decrease[ds]?|decline[ds]?|down|fell|lower)\b/i.test(quote);
    add("scale_math", close(expected, o.value) || signFromWords, "reject", `${o.value_as_written} × ${p.percent ? "1/100" : scale} = ${expected}, got ${o.value}`);
    if (kpi) add("unit_matches", (kpi.unit === "percent") === p.percent, "reject", `catalog unit ${kpi.unit} vs "${o.value_as_written}"`);
  }

  if (kpi) {
    const segOk = o.segment === null || (kpi.segments ?? []).includes(o.segment);
    add("catalog_segment", segOk, "reject", `segment ${o.segment} not in catalog for ${kpi.id}`);
    const inRange = (!kpi.valid_from || o.period_end >= kpi.valid_from) && (!kpi.valid_to || o.period_end <= kpi.valid_to);
    add("catalog_validity", inRange, "reject", `${o.period_end} outside ${kpi.valid_from ?? "…"}–${kpi.valid_to ?? "…"}`);
  }

  add("period_is_quarter_end", isQuarterEnd(o.period_end, ctx.fiscalYearEndMonth), "review", `${o.period_end} is not a fiscal quarter end`);
  add("period_before_filing", o.period_end < ctx.filingDate, "review", `${o.period_end} is not before filing ${ctx.filingDate}`);
  add("not_approximate", !o.approximate, "review", "value is approximate");
  return checks;
}

export function statusOf(checks: Check[]): Status {
  if (checks.some((c) => !c.ok && c.severity === "reject")) return "rejected";
  if (checks.some((c) => !c.ok)) return "needs_review";
  return "verified";
}

// ---------------------------------------------------------------------------
// Cross-document checks over a company's whole set of observations

export const seriesKey = (o: Pick<Observation, "kpi_id" | "segment" | "period_end">) =>
  `${o.kpi_id}|${o.segment ?? ""}|${o.period_end}`;

/**
 * Adds review checks in place:
 *  - cross_document: the same KPI+period from two filings disagrees beyond rounding (possible restatement)
 *  - trend_outlier: a QoQ move far larger than the series' typical move
 */
export function crossValidate(obs: ValidatedObservation[], outlierFactor = 5): void {
  const live = obs.filter((o) => o.status !== "rejected");

  const byKey = new Map<string, ValidatedObservation[]>();
  for (const o of live) byKey.set(seriesKey(o), [...(byKey.get(seriesKey(o)) ?? []), o]);
  for (const group of byKey.values()) {
    const fromOtherFilings = (o: ValidatedObservation) => group.filter((g) => g.source.accession !== o.source.accession);
    for (const o of group) {
      const conflicts = fromOtherFilings(o).filter((g) => Math.abs(g.value - o.value) > roundingSlack(g) + roundingSlack(o) + 1e-9);
      if (conflicts.length) {
        o.checks.push({
          rule: "cross_document",
          ok: false,
          severity: "review",
          detail: conflicts.map((c) => `${c.source.accession} says ${c.value_as_written}`).join("; "),
        });
        o.status = statusOf(o.checks);
      }
    }
  }

  // One value per period (latest filing wins) for the trend check.
  const series = new Map<string, ValidatedObservation[]>();
  for (const o of live) {
    const k = `${o.kpi_id}|${o.segment ?? ""}`;
    series.set(k, [...(series.get(k) ?? []), o]);
  }
  for (const points of series.values()) {
    const latest = new Map<string, ValidatedObservation>();
    for (const o of points) {
      const cur = latest.get(o.period_end);
      if (!cur || o.source.filing_date > cur.source.filing_date) latest.set(o.period_end, o);
    }
    const sorted = [...latest.values()].sort((a, b) => a.period_end.localeCompare(b.period_end));
    if (sorted.length < 5) continue;
    const moves = sorted.slice(1).map((o, i) => Math.abs(o.value - sorted[i].value));
    const typical = [...moves].sort((a, b) => a - b)[Math.floor(moves.length / 2)];
    if (typical === 0) continue;
    moves.forEach((m, i) => {
      if (m > outlierFactor * typical) {
        const o = sorted[i + 1];
        o.checks.push({ rule: "trend_outlier", ok: false, severity: "review", detail: `QoQ move ${m} vs typical ${typical}` });
        o.status = statusOf(o.checks);
      }
    });
  }
}
