import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { CompanySearch } from "@/components/company-search";
import { getPublishedCompanies } from "@/lib/providers/filings";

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
      <Suspense fallback={<div className="mt-6 h-7" />}>
        <Featured />
      </Suspense>
      <p className="mt-10 text-xs text-muted">
        Financials are live from SEC XBRL. Operating KPIs are extracted from earnings releases and checked
        before they are published.
      </p>
    </div>
  );
}

/** Companies with published operating KPIs. Rendered per request so it never needs the database at build time. */
async function Featured() {
  await connection();
  const companies = await getPublishedCompanies().catch(() => []);
  if (!companies.length) return null;
  return (
    <div className="mt-6 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Try:</span>
      {companies.map((c) => (
        <Link
          key={c.ticker}
          href={`/company/${c.ticker}`}
          title={c.name}
          className="rounded-full border border-border bg-surface px-3 py-1 font-mono text-xs hover:border-accent"
        >
          {c.ticker}
        </Link>
      ))}
    </div>
  );
}
