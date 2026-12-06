/**
 * One structured-output call to Claude, shared by the catalog proposer and the
 * extractor. Responses are schema-valid JSON (output_config.format via Zod).
 *
 * Auth: the zero-arg client picks up `ant auth login` or ANTHROPIC_API_KEY.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const DEFAULT_MODEL = "claude-opus-5-5";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

let client: Anthropic | undefined;
const anthropic = () => (client ??= new Anthropic());

export interface StructuredCall<T extends z.ZodType> {
  schema: T;
  /** Stable instructions (+ catalog). Cached: keep it byte-identical across calls. */
  system: string;
  /** Per-call content, e.g. the document. Goes after the cache breakpoint. */
  user: string;
  model?: string;
  effort?: Effort;
  maxTokens?: number;
}

export interface StructuredResult<T> {
  data: T;
  model: string; // the model that actually served it (may differ if a fallback ran)
  usage: Anthropic.Beta.BetaUsage;
}

export async function callStructured<T extends z.ZodType>(call: StructuredCall<T>): Promise<StructuredResult<z.infer<T>>> {
  // Streamed so long thinking + output can't hit the HTTP timeout; finalMessage() still parses.
  const stream = anthropic().beta.messages.stream({
    model: call.model ?? DEFAULT_MODEL,
    max_tokens: call.maxTokens ?? 32000,
    // Re-run a policy decline on a fallback model instead of failing the document.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: call.effort ?? "medium", format: betaZodOutputFormat(call.schema) },
    system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: call.user }],
  });
  const response = await stream.finalMessage();

  if (response.stop_reason === "refusal") {
    throw new Error(`refused (${response.stop_details?.category ?? "unknown"}): ${response.stop_details?.explanation ?? ""}`);
  }
  if (response.stop_reason === "max_tokens") throw new Error("hit max_tokens before the JSON was complete");
  if (!response.parsed_output) throw new Error("response did not parse against the schema");
  return { data: response.parsed_output, model: response.model, usage: response.usage };
}
