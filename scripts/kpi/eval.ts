/**
 * M2: extract + validate against hand-labelled ground truth, and print a scorecard.
 *
 *   npm run kpi:eval -- GOOGL
 *   npm run kpi:eval -- GOOGL --effort low
 *   npm run kpi:eval -- GOOGL --model claude-sonnet-5-5 --force
 *
 * Extractions are cached (see pipeline.ts): re-scoring after a validator change is free;
 * a prompt/model/effort change re-runs the model.
 *
 * Success bar (KPI_EXTRACTION_PLAN.md §1): ≥ 98% of auto-accepted (verified) points match
 * ground truth exactly, and no verified point without a verified quote (true by construction).
 */
import "./env";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { closeDb } from "../../src/lib/extraction/db";
import type { Effort } from "../../src/lib/extraction/llm";
import { extractCompany, validateCompany } from "../../src/lib/extraction/pipeline";
import { readGroundTruth, type GroundTruthLabel } from "../../src/lib/extraction/schema";
import { dataDir } from "../../src/lib/extraction/store";
import { seriesKey, type ValidatedObservation } from "../../src/lib/extraction/validate";

// $ per million tokens: input, output, cache read, cache write (5-minute).
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};

function parseArgs(argv: string[]) {
  const tickers: string[] = [];
  let model: string | undefined, effort: Effort | undefined, force = false, verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--model") model = argv[++i];
    else if (a === "--effort") effort = argv[++i] as Effort;
    else if (a === "--force") force = true;
    else if (a === "-v" || a === "--verbose") verbose = true;
    else tickers.push(a.toUpperCase());
  }
  if (!tickers.length) {
    const dir = path.join(dataDir(), "eval");
    if (existsSync(dir)) tickers.push(...readdirSync(dir).filter((f) => /^[A-Z]+\.json$/.test(f)).map((f) => f.replace(".json", "")));
  }
  return { tickers, model, effort, force, verbose };
}

const sameValue = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");
const fmt = (o: ValidatedObservation) => `${o.kpi_id}${o.segment ? `/${o.segment}` : ""} ${o.period_end} = ${o.value_as_written}`;

async function evalTicker(ticker: string, args: ReturnType<typeof parseArgs>) {
  const gt = readGroundTruth(ticker);
  const accessions = [...new Set(gt.labels.map((l) => l.accession))];

  console.log(`\n${ticker}: extracting ${accessions.length} labelled filings…`);
  const summary = await extractCompany(ticker, {
    model: args.model, effort: args.effort, force: args.force, accessions, log: console.log,
  });
  const validated = await validateCompany(ticker);
  const exhibitAccession = new Map(validated.filings.flatMap((f) => f.exhibits.map((x) => [x.id, f.accession] as const)));
  const runs = validated.runs.filter((r) => accessions.includes(exhibitAccession.get(r.exhibitId)!));
  const obs = validated.observations.filter((o) => accessions.includes(o.source.accession));

  // Index ground truth by series key (value is the same whichever filing printed it).
  const truth = new Map<string, GroundTruthLabel>();
  for (const l of gt.labels) truth.set(seriesKey(l), l);
  const minPeriod = gt.labels.map((l) => l.period_end).sort()[0];

  // Recall: each label found in the filing it was read from.
  const missed = gt.labels.filter(
    (l) => !obs.some((o) => o.source.accession === l.accession && seriesKey(o) === seriesKey(l)),
  );

  // Accuracy: every observation whose key has a label (incl. comparatives from other filings).
  const scored = obs.filter((o) => truth.has(seriesKey(o)));
  const wrong = scored.filter((o) => !sameValue(o.value, truth.get(seriesKey(o))!.value));
  const verified = scored.filter((o) => o.status === "verified");
  const verifiedWrong = verified.filter((o) => wrong.includes(o));

  // False positives: observations for labelled-window periods that have no label.
  const extra = obs.filter((o) => !truth.has(seriesKey(o)) && o.period_end >= minPeriod);
  const outOfWindow = obs.filter((o) => !truth.has(seriesKey(o)) && o.period_end < minPeriod);

  const byStatus = (s: string) => obs.filter((o) => o.status === s).length;
  const usage = runs.reduce(
    (a, r) => ({ in: a.in + r.inputTokens, out: a.out + r.outputTokens, cr: a.cr + r.cacheReadTokens, cw: a.cw + r.cacheWriteTokens }),
    { in: 0, out: 0, cr: 0, cw: 0 },
  );
  const model = runs[0]?.model ?? args.model ?? "claude-opus-5-5";
  const price = PRICES[Object.keys(PRICES).find((k) => model.startsWith(k)) ?? "claude-opus-5-5"];
  const cost = (usage.in * price[0] + usage.out * price[1] + usage.cr * price[2] + usage.cw * price[3]) / 1e6;
  const barOk = verified.length > 0 && (verified.length - verifiedWrong.length) / verified.length >= 0.98;

  console.log(`
  ── ${ticker} scorecard ─────────────────────────────  ${model} · effort ${runs[0]?.effort ?? "?"} · ${runs[0]?.promptVersion ?? "?"} · catalog v${validated.catalog?.version ?? "?"}
  documents            ${runs.length} (${summary.extracted} extracted now, ${summary.reused} reused)${summary.failed.length ? `, ${summary.failed.length} FAILED` : ""}
  observations         ${obs.length}  verified ${byStatus("verified")} · needs_review ${byStatus("needs_review")} · rejected ${byStatus("rejected")}
  recall               ${pct(gt.labels.length - missed.length, gt.labels.length)}  (${gt.labels.length - missed.length}/${gt.labels.length} labels found in their filing)
  value accuracy       ${pct(scored.length - wrong.length, scored.length)}  (${scored.length - wrong.length}/${scored.length} labelled-key observations)
  auto-accept accuracy ${pct(verified.length - verifiedWrong.length, verified.length)}  (${verified.length - verifiedWrong.length}/${verified.length} verified)  ${barOk ? "✓ meets 98% bar" : "✗ below 98% bar"}
  auto-verify share    ${pct(verified.length, scored.length)} of labelled-key observations
  false positives      ${extra.length} unlabelled in-window observations${outOfWindow.length ? ` (+${outOfWindow.length} before the labelled window, ignored)` : ""}
  catalog suggestions  ${[...new Set(runs.flatMap((r) => r.otherKpisSeen))].join(", ") || "none"}
  extraction cost      $${cost.toFixed(3)} for the runs scored  ·  tokens in ${usage.in} out ${usage.out} cache-read ${usage.cr}`);

  const show = (title: string, lines: string[]) => {
    if (!lines.length) return;
    console.log(`\n  ${title} (${lines.length})`);
    for (const l of lines.slice(0, args.verbose ? Infinity : 15)) console.log(`    ${l}`);
    if (!args.verbose && lines.length > 15) console.log(`    … ${lines.length - 15} more (-v)`);
  };
  show("WRONG VALUES", wrong.map((o) => `${o.status.padEnd(12)} ${fmt(o)}  expected ${truth.get(seriesKey(o))!.value_as_written}  [${o.source.accession}]  "${o.quote.slice(0, 100)}"`));
  show("MISSED", missed.map((l) => `${l.kpi_id} ${l.period_end} = ${l.value_as_written} [${l.accession}]`));
  show("FALSE POSITIVES", extra.map((o) => `${o.status.padEnd(12)} ${fmt(o)} [${o.source.accession}] "${o.quote.slice(0, 100)}"`));
  show("REJECTED", obs.filter((o) => o.status === "rejected").map((o) => `${fmt(o)}: ${o.checks.filter((c) => !c.ok).map((c) => `${c.rule} (${c.detail})`).join("; ")}`));
  show("NEEDS REVIEW", obs.filter((o) => o.status === "needs_review").map((o) => `${fmt(o)}: ${o.checks.filter((c) => !c.ok).map((c) => `${c.rule} (${c.detail})`).join("; ")}`));
  show("FAILED DOCUMENTS", summary.failed.map((f) => `${f.exhibit}: ${f.error}`));
  const unreviewed = gt.labels.filter((l) => !l.reviewed).length;
  if (unreviewed) console.log(`\n  note: ${unreviewed}/${gt.labels.length} ground-truth labels are not yet human-reviewed`);
  return barOk;
}

async function run() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.tickers.length) throw new Error("no ground truth in data/eval/");
  let allOk = true;
  for (const t of args.tickers) allOk = (await evalTicker(t, args)) && allOk;
  process.exitCode = allOk ? 0 : 1;
}

run()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(closeDb);
