import { getPublishedCompanies } from "@/lib/providers/filings";
import { searchCompanies } from "@/lib/sec";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (q.trim().length < 1) return Response.json({ results: [] });
  try {
    const [results, published] = await Promise.all([
      searchCompanies(q, 8),
      // The badge is a nicety: search still works if the pipeline database is unreachable.
      getPublishedCompanies().catch(() => []),
    ]);
    const withKpis = new Set(published.map((c) => c.cik));
    return Response.json({
      results: results.map((c) => ({ ...c, hasOperatingKpis: withKpis.has(c.cik) })),
    });
  } catch (err) {
    return Response.json({ results: [], error: String(err) }, { status: 502 });
  }
}
