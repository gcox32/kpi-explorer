/**
 * Pipeline writes (reviews, re-runs that spend model tokens) have no auth yet.
 * Server Actions are public POST endpoints, so writes are allowed only in local
 * development, or when PIPELINE_WRITES=1 is set explicitly. Replace with a real
 * auth check before deploying the backend anywhere others can reach.
 */
export function pipelineWritesEnabled(): boolean {
  return process.env.NODE_ENV === "development" || process.env.PIPELINE_WRITES === "1";
}

export function assertPipelineWrites(): void {
  if (!pipelineWritesEnabled()) throw new Error("Pipeline writes are disabled (no auth yet). Set PIPELINE_WRITES=1 to enable.");
}

/** Who to record on reviews until there is auth. */
export const reviewerName = () => process.env.PIPELINE_REVIEWER ?? "local";
