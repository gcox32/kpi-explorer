import { searchCompanies } from "@/lib/sec";
import { SAMPLE_TICKERS } from "@/lib/providers/sample";

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams.get("q") ?? "";
  if (q.trim().length < 1) return Response.json({ results: [] });
  try {
    const results = await searchCompanies(q, 8);
    return Response.json({
      results: results.map((c) => ({ ...c, hasOperatingKpis: SAMPLE_TICKERS.includes(c.ticker) })),
    });
  } catch (err) {
    return Response.json({ results: [], error: String(err) }, { status: 502 });
  }
}
