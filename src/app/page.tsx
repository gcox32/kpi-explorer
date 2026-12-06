import Link from "next/link";
import { CompanySearch } from "@/components/company-search";
import { SAMPLE_TICKERS } from "@/lib/providers/sample";

export default function Home() {
  return (
    <div className="mx-auto max-w-2xl py-12">
      <h1 className="text-3xl font-semibold tracking-tight">The metrics companies actually report.</h1>
      <p className="mt-3 text-muted">
        Daily active users, trips, nights booked, paid subscribers. Search a public company to chart the
        operating KPIs it discloses, next to its standard financials.
      </p>
      <div className="mt-8">
        <CompanySearch size="lg" autoFocus />
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">Try:</span>
        {SAMPLE_TICKERS.map((t) => (
          <Link
            key={t}
            href={`/company/${t}`}
            className="rounded-full border border-border bg-surface px-3 py-1 font-mono text-xs hover:border-accent"
          >
            {t}
          </Link>
        ))}
      </div>
      <p className="mt-10 rounded-lg bg-sample-bg p-3 text-xs text-sample-fg">
        Prototype: financials are live from SEC XBRL. Operating KPIs are <strong>sample data</strong> until a real
        KPI source is connected.
      </p>
    </div>
  );
}
