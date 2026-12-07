import { z } from "zod";
import { redact, type AgentAnnotation } from "@bumpscope/core";

const Severity = z.enum(["critical", "high", "medium", "low", "info", "unknown"]);

/** What the agent must return (one fenced ```json block). */
export const AgentOutputSchema = z.object({
  risk: Severity,
  rationale: z.string().min(1).max(4000),
  concerns: z.array(z.object({ text: z.string().min(1).max(1500), citations: z.array(z.string()).default([]) })).max(20).default([]),
  manualChecks: z.array(z.object({ route: z.string().optional(), steps: z.array(z.string().min(1)).min(1).max(12) })).max(15).default([]),
  citations: z.array(z.string()).default([]),
});
export type AgentOutput = z.output<typeof AgentOutputSchema>;

/** The last fenced ```json block, else the outermost `{…}`. */
export function extractJson(text: string): unknown {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)];
  const candidate = fences.length ? fences[fences.length - 1]![1]! : text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  if (!candidate.trim()) throw new Error("no JSON block found in the reply");
  try { return JSON.parse(candidate); } catch (e) { throw new Error(`invalid JSON: ${(e as Error).message}`); }
}

export function parseOutput(text: string): AgentOutput {
  const json = extractJson(text);
  const res = AgentOutputSchema.safeParse(json);
  if (!res.success) throw new Error(res.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "));
  return res.data;
}

export interface FilterResult { annotation?: AgentAnnotation; dropped: number; reason?: string }

/**
 * Citation post-filter. A concern survives only if it cites at least one real evidence ref or existing `file:line`.
 * If nothing valid is cited anywhere the whole annotation is rejected: an uncited opinion is not evidence.
 */
export function toAnnotation(out: AgentOutput, agent: string, isCitable: (c: string) => boolean, model?: string): FilterResult {
  const valid = (cs: string[]) => cs.map((c) => c.trim()).filter((c) => isCitable(c));
  const kept = out.concerns.map((c) => ({ text: c.text, cites: valid(c.citations) })).filter((c) => c.cites.length);
  const dropped = out.concerns.length - kept.length;
  const citations = [...new Set([...kept.flatMap((c) => c.cites), ...valid(out.citations)])];
  if (!citations.length) return { dropped, reason: "no claim cited valid evidence (an evidence ref or an existing file:line)" };
  return {
    dropped,
    annotation: {
      agent, ...(model ? { model } : {}),
      risk: out.risk,
      rationale: redact(out.rationale),
      behaviouralConcerns: kept.map((c) => redact(c.text)),
      manualChecks: out.manualChecks.map((m) => ({ ...(m.route ? { route: m.route } : {}), steps: m.steps.map(redact) })),
      citations,
    },
  };
}
