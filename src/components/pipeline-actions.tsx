"use client";

import { useActionState, useState } from "react";
import {
  extractOutstanding,
  reviewObservation,
  rerunFiling,
  revalidate,
  type ActionResult,
} from "@/app/pipeline/actions";

type Action = (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;

const ACTIONS = { extractOutstanding, rerunFiling, revalidate } satisfies Record<string, Action>;

function Result({ state }: { state: ActionResult | null }) {
  if (!state) return null;
  return <span className={`text-[11px] ${state.ok ? "text-good" : "text-bad"}`}>{state.message}</span>;
}

const btn =
  "rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium hover:bg-background disabled:cursor-wait disabled:opacity-50";

/** A one-button form for a pipeline operation (re-run, extract, revalidate). */
export function PipelineButton({
  action,
  fields,
  label,
  pendingLabel,
  title,
}: {
  action: keyof typeof ACTIONS;
  fields: Record<string, string>;
  label: string;
  pendingLabel: string;
  title?: string;
}) {
  const [state, formAction, pending] = useActionState(ACTIONS[action], null);
  return (
    <form action={formAction} className="inline-flex items-center gap-2">
      {Object.entries(fields).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <button type="submit" disabled={pending} className={btn} title={title}>
        {pending ? pendingLabel : label}
      </button>
      {!pending && <Result state={state} />}
    </form>
  );
}

/** Approve / reject / correct one observation. */
export function ReviewControls({ observationId, reviewed }: { observationId: number; reviewed: boolean }) {
  const [state, formAction, pending] = useActionState(reviewObservation, null);
  const [correcting, setCorrecting] = useState(false);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="observationId" value={observationId} />
      {correcting ? (
        <>
          <input
            name="correctedValue"
            required
            autoFocus
            placeholder="e.g. 1.2 billion"
            className="w-36 rounded-md border border-border bg-background px-2 py-1 text-xs"
          />
          <input name="note" placeholder="note (optional)" className="w-44 rounded-md border border-border bg-background px-2 py-1 text-xs" />
          <button name="decision" value="correct" disabled={pending} className={btn}>
            {pending ? "Saving…" : "Save correction"}
          </button>
          <button type="button" onClick={() => setCorrecting(false)} className="text-xs text-muted hover:underline">
            cancel
          </button>
        </>
      ) : (
        <>
          <button name="decision" value="approve" disabled={pending} className={`${btn} text-good`}>
            Approve
          </button>
          <button name="decision" value="reject" disabled={pending} className={`${btn} text-bad`}>
            Reject
          </button>
          <button type="button" onClick={() => setCorrecting(true)} disabled={pending} className={btn}>
            Correct…
          </button>
          {reviewed && <span className="text-[11px] text-muted">changes the earlier decision</span>}
        </>
      )}
      {!pending && <Result state={state} />}
    </form>
  );
}
