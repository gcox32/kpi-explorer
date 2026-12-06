/** Per-ticker list of cached earnings releases: data/raw/{ticker}/manifest.json. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const DATA_DIR = path.join(process.cwd(), "data");
export const RAW_DIR = path.join(DATA_DIR, "raw");

export interface ExhibitRef {
  type: string; // "EX-99.1"
  name: string; // file name on EDGAR
  description: string;
  url: string;
  /** Local base name: data/raw/{ticker}/{file}.html|.md */
  file: string;
}

export interface ManifestEntry {
  accession: string;
  form: string; // 8-K, 8-K/A, 6-K
  filingDate: string;
  reportDate: string;
  items: string[];
  /** Last fiscal quarter end before the filing date: the quarter the release most likely reports. */
  fiscalPeriodEnd: string;
  filingUrl: string;
  /** All EX-99.x HTML exhibits (press release, shareholder letter, …), EX-99.1 first. */
  exhibits: ExhibitRef[];
}

export function readManifest(ticker: string): ManifestEntry[] {
  const p = path.join(RAW_DIR, ticker, "manifest.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as ManifestEntry[]) : [];
}

export const exhibitPath = (ticker: string, file: string, ext: "html" | "md") =>
  path.join(RAW_DIR, ticker, `${file}.${ext}`);

/** Last day of the most recent fiscal quarter that ended strictly before `date`. */
export function lastQuarterEndBefore(date: string, fiscalYearEndMonth: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  // Quarter-end months for this fiscal calendar, e.g. FYE 12 → 3, 6, 9, 12.
  const qMonths = [0, 1, 2, 3].map((i) => ((fiscalYearEndMonth - 1 + 3 * (i + 1)) % 12) + 1);
  for (let back = 0; back < 13; back++) {
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1 - back; // candidate month (may be ≤ 0)
    const cand = new Date(Date.UTC(y, m, 0)); // last day of candidate month
    const month = cand.getUTCMonth() + 1;
    if (qMonths.includes(month) && cand < d) return cand.toISOString().slice(0, 10);
  }
  throw new Error(`no quarter end before ${date}`);
}
