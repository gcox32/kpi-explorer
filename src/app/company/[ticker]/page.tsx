import { notFound } from "next/navigation";
import { Suspense } from "react";
import { KpiCard } from "@/components/kpi-card";
import { getCompanyKpis } from "@/lib/providers";
import { findCompanyByTicker } from "@/lib/sec";
import type { KpiSeries } from "@/lib/types";

export async function generateMetadata({ params }: PageProps<"/company/[ticker]">) {
  const { ticker } = await params;
  return { title: ticker.toUpperCase() };
}

export default function CompanyPage({ params }: PageProps<"/company/[ticker]">) {
  return (
    <Suspense fallback={<CompanySkeleton />}>
      <CompanyView params={params} />
    </Suspense>
  );
}

async function CompanyView({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker } = await params;
  const company = await findCompanyByTicker(decodeURIComponent(ticker));
  if (!company) notFound();

  const { series, errors } = await getCompanyKpis(company);
  const operating = series.filter((s) => s.category === "operating");
  const financial = series.filter((s) => s.category === "financial");

  return (
    <div className="space-y-10">
      <div>
        <div className="flex items-baseline gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">{company.name}</h1>
          <span className="font-mono text-sm text-muted">{company.ticker}</span>
        </div>
        <p className="mt-1 text-xs text-muted">
          CIK {company.cik} ·{" "}
          <a
            className="hover:underline"
            href={`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${company.cik}`}
            target="_blank"
            rel="noreferrer"
          >
            SEC filings ↗
          </a>
        </p>
      </div>

      {errors.length > 0 && (
        <div role="alert" className="rounded-lg border border-border bg-surface p-3 text-sm text-bad">
          Some data could not be loaded: {errors.map((e) => `${e.provider} (${e.message})`).join("; ")}
        </div>
      )}

      <Section
        title="Operating KPIs"
        subtitle="Company-specific metrics disclosed in earnings materials and filings."
        series={operating}
        empty="No operating KPIs available for this company yet."
      />
      <Section
        title="Financials"
        subtitle="Standardized figures from SEC XBRL filings."
        series={financial}
        empty="No XBRL financial data found."
      />
    </div>
  );
}

function Section({ title, subtitle, series, empty }: { title: string; subtitle: string; series: KpiSeries[]; empty: string }) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mb-4 text-xs text-muted">{subtitle}</p>
      {series.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">{empty}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {series.map((s) => (
            <KpiCard key={s.id} series={s} />
          ))}
        </div>
      )}
    </section>
  );
}

function CompanySkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading company">
      <div className="h-8 w-64 animate-pulse rounded bg-border" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-72 animate-pulse rounded-xl border border-border bg-surface" />
        ))}
      </div>
    </div>
  );
}
