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
