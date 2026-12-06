import type { ExtractionState, PointStatus, StatusObservation } from "@/lib/extraction/status";
import type { Status } from "@/lib/extraction/validate";
import { formatDate } from "@/lib/format";

const STATUS_STYLE: Record<PointStatus, string> = {
  verified: "border-good/40 text-good",
  needs_review: "border-sample-fg/40 bg-sample-bg text-sample-fg",
  rejected: "border-bad/40 text-bad",
  approved: "border-good bg-good/10 text-good",
  corrected: "border-good bg-good/10 text-good",
  dismissed: "border-bad/40 bg-bad/10 text-bad line-through",
};
const STATUS_LABEL: Record<PointStatus, string> = {
  verified: "verified",
  needs_review: "review",
  rejected: "rejected",
  approved: "approved",
  corrected: "corrected",
  dismissed: "dismissed",
};

export function StatusBadge({ status }: { status: PointStatus }) {
  return (
    <span className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

const STATE_STYLE: Record<ExtractionState, string> = {
  current: "text-good",
  stale: "text-sample-fg",
  failed: "text-bad",
  missing: "text-muted",
};

export function StateLabel({ state, reason }: { state: ExtractionState; reason?: string }) {
  return (
    <span className={`text-xs ${STATE_STYLE[state]}`} title={reason}>
      {state}
    </span>
  );
}

export function Counts({ verified, needs_review, rejected, reviewed }: Record<Status, number> & { reviewed?: number }) {
  return (
    <span className="inline-flex gap-3 text-xs tabular-nums">
      <span className="text-good">{verified} verified</span>
      <span className={needs_review ? "text-sample-fg" : "text-muted"}>{needs_review} to review</span>
      <span className={rejected ? "text-bad" : "text-muted"}>{rejected} rejected</span>
      {reviewed !== undefined && <span className="text-muted">{reviewed} human-reviewed</span>}
    </span>
  );
}

/** One observation with its evidence: quote, source, failed checks, and any human decision. */
export function ObservationEvidence({ o }: { o: StatusObservation }) {
  const failed = o.checks.filter((c) => !c.ok);
  const r = o.review;
  return (
    <div className="space-y-1.5">
      <blockquote className="border-l-2 border-border pl-3 text-xs leading-relaxed text-fg/80">{o.quote}</blockquote>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <a className="hover:underline" href={o.source.url} target="_blank" rel="noreferrer">
          {o.source.exhibit} · filed {formatDate(o.source.filing_date)} ↗
        </a>
        <span className="font-mono">{o.source.accession}</span>
        <span>as written: {o.value_as_written}{o.approximate ? " (approx.)" : ""}</span>
      </div>
      {failed.length > 0 && (
        <ul className="space-y-0.5 text-[11px]">
          {failed.map((c) => (
            <li key={c.rule} className={c.severity === "reject" ? "text-bad" : "text-sample-fg"}>
              <span className="font-mono">{c.rule}</span>
              {c.detail ? ` — ${c.detail}` : ""}
            </li>
          ))}
        </ul>
      )}
      {r && (
        <p className="text-[11px] text-muted">
          {r.decision === "approve" ? "Approved" : r.decision === "reject" ? "Rejected" : `Corrected to ${r.correctedValue?.toLocaleString()}`}{" "}
          by {r.reviewer} · {formatDate(r.createdAt.slice(0, 10))}
          {r.note ? ` · “${r.note}”` : ""}
        </p>
      )}
    </div>
  );
}
