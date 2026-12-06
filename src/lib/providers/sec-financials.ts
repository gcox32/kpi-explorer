import "server-only";
import { cacheLife } from "next/cache";
import { filingUrl, secFetchJson } from "../sec";
import type { KpiPoint, KpiSeries, KpiUnit, KpiKind } from "../types";
import type { KpiProvider } from "./types";

/**
 * Standardized financials from SEC XBRL "companyfacts".
 *
 * Note: companyfacts only includes standard taxonomies (us-gaap, ifrs-full, dei…).
 * Company-specific operating KPIs (DAU, trips, nights booked) are NOT tagged in XBRL,
 * so this provider covers financials only.
 */

interface Fact {
  start?: string;
  end: string;
  val: number;
  accn: string;
  fy: number;
  fp: string;
  form: string;
  filed: string;
}
interface CompanyFacts {
  facts: Record<string, Record<string, { units: Record<string, Fact[]> }>>;
}

interface MetricSpec {
  id: string;
  name: string;
  unit: KpiUnit;
  kind: KpiKind;
  description: string;
  /** Candidate [taxonomy, concept, unit] in priority order; the one with the most recent data wins. */
  concepts: [string, string, string][];
}

const METRICS: MetricSpec[] = [
  {
    id: "revenue",
    name: "Revenue",
    unit: "currency",
    kind: "flow",
    description: "Total revenue as reported in XBRL financial statements.",
    concepts: [
      ["us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax", "USD"],
      ["us-gaap", "Revenues", "USD"],
      ["us-gaap", "SalesRevenueNet", "USD"],
      ["ifrs-full", "Revenue", "USD"],
      ["ifrs-full", "Revenue", "EUR"],
    ],
  },
  {
    id: "net-income",
    name: "Net income",
    unit: "currency",
    kind: "flow",
    description: "Net income (loss) attributable to the company.",
    concepts: [
      ["us-gaap", "NetIncomeLoss", "USD"],
      ["ifrs-full", "ProfitLossAttributableToOwnersOfParent", "USD"],
      ["ifrs-full", "ProfitLossAttributableToOwnersOfParent", "EUR"],
    ],
  },
  {
    id: "shares-outstanding",
    name: "Shares outstanding",
    unit: "count",
    kind: "level",
    description: "Common shares outstanding, from the filing cover page.",
    concepts: [["dei", "EntityCommonStockSharesOutstanding", "shares"]],
  },
];

const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;

/** Keep the most recently filed value for each (start, end) period. */
function latestPerPeriod(facts: Fact[]): Fact[] {
  const map = new Map<string, Fact>();
  for (const f of facts) {
    const key = `${f.start ?? ""}|${f.end}`;
    const prev = map.get(key);
    if (!prev || f.filed > prev.filed) map.set(key, f);
  }
  return [...map.values()];
}

function toPoint(cik: string, f: Fact, derived = false): KpiPoint {
  return {
    periodStart: f.start,
    periodEnd: f.end,
    value: f.val,
    derived,
    source: { label: `${f.form} filed ${f.filed}`, url: filingUrl(cik, f.accn) },
  };
}

/** Quarterly points for a flow: 3-month facts, plus Q4 derived as FY − (Q1+Q2+Q3). */
function quarterlyFlow(cik: string, facts: Fact[]): KpiPoint[] {
  const periods = latestPerPeriod(facts.filter((f) => f.start));
  const quarters = periods.filter((f) => {
    const d = days(f.start!, f.end);
    return d >= 80 && d <= 100;
  });
  const annuals = periods.filter((f) => {
    const d = days(f.start!, f.end);
    return d >= 350 && d <= 380;
  });
  const points = quarters.map((q) => toPoint(cik, q));
  const quarterEnds = new Set(quarters.map((q) => q.end));
  for (const fy of annuals) {
    if (quarterEnds.has(fy.end)) continue;
    const inYear = quarters.filter((q) => q.start! >= fy.start! && q.end < fy.end);
    if (inYear.length !== 3) continue;
    const q4: Fact = {
      ...fy,
      start: inYear.reduce((m, q) => (q.end > m ? q.end : m), inYear[0].end),
      val: fy.val - inYear.reduce((s, q) => s + q.val, 0),
    };
    points.push(toPoint(cik, q4, true));
  }
  return points.sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

/** Fiscal-year points, for filers that only tag annual reports (e.g. 20-F foreign issuers). */
function annualFlow(cik: string, facts: Fact[]): KpiPoint[] {
  return latestPerPeriod(facts.filter((f) => f.start && days(f.start, f.end) >= 350 && days(f.start, f.end) <= 380))
    .map((f) => toPoint(cik, f))
    .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

function levelSeries(cik: string, facts: Fact[]): KpiPoint[] {
  return latestPerPeriod(facts)
    .map((f) => toPoint(cik, f))
    .sort((a, b) => a.periodEnd.localeCompare(b.periodEnd));
}

async function getSecFinancials(cik: string): Promise<KpiSeries[]> {
  "use cache";
  cacheLife("hours");
  let data: CompanyFacts;
  try {
    data = await secFetchJson<CompanyFacts>(
      `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`,
    );
  } catch {
    return []; // No XBRL facts (e.g. funds, very new registrants).
  }

  const out: KpiSeries[] = [];
  for (const m of METRICS) {
    let best: KpiPoint[] = [];
    let unitUsed = "";
    let frequency: KpiSeries["frequency"] = "quarterly";
    for (const [tax, concept, unit] of m.concepts) {
      const facts = data.facts[tax]?.[concept]?.units[unit];
      if (!facts?.length) continue;
      let freq: KpiSeries["frequency"] = "quarterly";
      let pts = m.kind === "flow" ? quarterlyFlow(cik, facts) : levelSeries(cik, facts);
      if (!pts.length && m.kind === "flow") {
        pts = annualFlow(cik, facts);
        freq = "annual";
      }
      const last = pts.at(-1)?.periodEnd ?? "";
      if (last > (best.at(-1)?.periodEnd ?? "")) {
        best = pts;
        unitUsed = unit;
        frequency = freq;
      }
    }
    if (!best.length) continue;
    out.push({
      id: m.id,
      name: m.name,
      description: m.description,
      unit: m.unit,
      currency: m.unit === "currency" ? unitUsed : undefined,
      kind: m.kind,
      category: "financial",
      frequency,
      points: best.slice(frequency === "annual" ? -10 : -24),
      provenance: {
        provider: "sec-financials",
        providerLabel: "SEC XBRL",
        isSample: false,
        note:
          m.kind !== "flow"
            ? undefined
            : frequency === "annual"
              ? "Annual only: this filer does not tag quarterly figures."
              : "Q4 values are derived as fiscal year minus Q1–Q3.",
      },
    });
  }
  return out;
}

export const secFinancialsProvider: KpiProvider = {
  id: "sec-financials",
  label: "SEC XBRL financials",
  covers: () => true,
  getSeries: (company) => getSecFinancials(company.cik),
};
