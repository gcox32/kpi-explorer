/** Per-ticker list of fetched earnings-release filings, stored at "{ticker}/manifest.json". */
import { createHash } from "node:crypto";
import type { DocumentStore } from "./store";

export interface ExhibitRef {
  type: string; // "EX-99.1"
  name: string; // file name on EDGAR
  description: string;
  url: string;
  /** Store key stem: "{ticker}/{file}.html" (as fetched) and "{ticker}/{file}.md" (cleaned). */
  file: string;
  /** Converter that produced the .md, e.g. "html-md@2". Observations record this too. */
  converter?: string;
  /** sha256 of the .md. A quote verified against one hash must be re-validated against another. */
  textSha256?: string;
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

export const manifestKey = (ticker: string) => `${ticker}/manifest.json`;
export const exhibitKey = (ticker: string, file: string, ext: "html" | "md") => `${ticker}/${file}.${ext}`;

export async function readManifest(store: DocumentStore, ticker: string): Promise<ManifestEntry[]> {
  const body = await store.get(manifestKey(ticker));
  return body ? (JSON.parse(body) as ManifestEntry[]) : [];
}

export async function writeManifest(store: DocumentStore, ticker: string, entries: ManifestEntry[]) {
  const sorted = [...entries].sort((a, b) => a.filingDate.localeCompare(b.filingDate));
  await store.put(manifestKey(ticker), JSON.stringify(sorted, null, 2) + "\n");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Last day of the most recent fiscal quarter that ended strictly before `date`. */
export function lastQuarterEndBefore(date: string, fiscalYearEndMonth: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  // Quarter-end months for this fiscal calendar, e.g. FYE 12 → 3, 6, 9, 12.
  const qMonths = [0, 1, 2, 3].map((i) => ((fiscalYearEndMonth - 1 + 3 * (i + 1)) % 12) + 1);
  for (let back = 0; back < 13; back++) {
    const cand = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1 - back, 0)); // last day of month
    if (qMonths.includes(cand.getUTCMonth() + 1) && cand < d) return cand.toISOString().slice(0, 10);
  }
  throw new Error(`no quarter end before ${date}`);
}
