"use server";

import { updateTag } from "next/cache";
import { COMPANIES } from "@/lib/extraction/companies";
import { assertPipelineWrites, reviewerName } from "@/lib/extraction/permissions";
import { extractCompany, validateCompany } from "@/lib/extraction/pipeline";
import { getFilings, getObservationOwner, insertReview, type ReviewDecision } from "@/lib/extraction/repo";
import { parseWritten } from "@/lib/extraction/validate";
import { companyKpisTag } from "@/lib/providers/filings";

export interface ActionResult {
  ok: boolean;
  message: string;
}

const DECISIONS: ReviewDecision[] = ["approve", "reject", "correct"];
const SCALE = { units: 1, thousands: 1e3, millions: 1e6, billions: 1e9 } as const;

/** "1.2 billion", "$460B", "12%", "181,798" → base-unit number (percent as a fraction, like extraction). */
function parseCorrection(raw: string): number | null {
  const p = parseWritten(raw.trim());
  if (!p) return null;
  const v = p.n * SCALE[p.wordScale ?? "units"];
  return p.percent ? v / 100 : v;
}

function fail(message: string): ActionResult {
  return { ok: false, message };
}

function knownTicker(raw: FormDataEntryValue | null): string | null {
  const t = String(raw ?? "").toUpperCase();
  return COMPANIES.some((c) => c.ticker === t) ? t : null;
}

/** Approve, reject or correct one observation. Latest decision wins; history is kept. */
export async function reviewObservation(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  assertPipelineWrites();
  const id = Number(form.get("observationId"));
  const decision = String(form.get("decision")) as ReviewDecision;
  if (!Number.isSafeInteger(id) || id <= 0) return fail("Bad observation id");
  if (!DECISIONS.includes(decision)) return fail("Bad decision");

  const owner = await getObservationOwner(id);
  if (!owner) return fail("Observation not found");

  let correctedValue: number | null = null;
  if (decision === "correct") {
    correctedValue = parseCorrection(String(form.get("correctedValue") ?? ""));
    if (correctedValue === null || !Number.isFinite(correctedValue)) return fail("Enter a number, e.g. 1.2 billion or 181,798");
  }
  const note = String(form.get("note") ?? "").trim().slice(0, 1000) || null;

  await insertReview({ observationId: id, decision, correctedValue, note, reviewer: reviewerName() });
  updateTag(companyKpisTag(owner.ticker)); // company page charts; also re-renders this page
  return { ok: true, message: decision === "correct" ? `Corrected to ${correctedValue}` : `${decision === "approve" ? "Approved" : "Rejected"}` };
}

/** Re-extract one filing (all its exhibits) with the active catalog, then re-validate the company. */
export async function rerunFiling(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  assertPipelineWrites();
  const ticker = knownTicker(form.get("ticker"));
  const accession = String(form.get("accession") ?? "");
  if (!ticker) return fail("Unknown company");
  if (!(await getFilings(ticker, { accessions: [accession] })).length) return fail("Filing not found");

  try {
    const s = await extractCompany(ticker, { accessions: [accession], force: true });
    await validateCompany(ticker);
    updateTag(companyKpisTag(ticker));
    return s.failed.length ? fail(`Failed: ${s.failed.map((f) => f.error).join("; ")}`) : { ok: true, message: `Re-extracted ${s.extracted} exhibit(s)` };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/** Extract every exhibit that is missing, stale or failed; leave current ones alone. */
export async function extractOutstanding(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  assertPipelineWrites();
  const ticker = knownTicker(form.get("ticker"));
  if (!ticker) return fail("Unknown company");
  try {
    const s = await extractCompany(ticker);
    await validateCompany(ticker);
    updateTag(companyKpisTag(ticker));
    const msg = `${s.extracted} extracted, ${s.reused} already current`;
    return s.failed.length ? fail(`${msg}, ${s.failed.length} failed: ${s.failed[0].error}`) : { ok: true, message: msg };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/** Re-run deterministic validation over stored extractions (no model calls). */
export async function revalidate(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  assertPipelineWrites();
  const ticker = knownTicker(form.get("ticker"));
  if (!ticker) return fail("Unknown company");
  const v = await validateCompany(ticker);
  updateTag(companyKpisTag(ticker));
  return { ok: true, message: `Validated ${v.observations.length} observations` };
}
