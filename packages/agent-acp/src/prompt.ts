import type { EvidenceBundle } from "@bumpscope/core";

/** Bump when the contract changes; recorded in dry-run output. */
export const PROMPT_VERSION = 1;

const SYSTEM = `You are a read-only upgrade reviewer for a frontend application.
You must not modify files, run commands or fetch anything. You may read files in the repository (and only those) to understand how the package is used.

A static analysis already found the facts below. Your job is what static analysis cannot see: behavioural risk for THESE usages
(changed defaults, styling and layout, timing, accessibility, focus management, SSR/hydration, bundle-level side effects), concrete manual checks a developer can follow,
and an overall risk level. Do not repeat the static findings. Do not invent changes that the evidence does not support: if you cannot tell, say what is unknown.

Reply with exactly one fenced \`\`\`json block and nothing else, shaped as:
{
  "risk": "critical|high|medium|low|info|unknown",
  "rationale": "2-4 sentences",
  "concerns": [{ "text": "one behavioural risk", "citations": ["src/Foo.tsx:12", "api:@scope/pkg:Button"] }],
  "manualChecks": [{ "route": "/optional/route", "steps": ["do this", "then verify that"] }],
  "citations": []
}
Every concern MUST cite at least one evidence \`ref\` from the bundle or an existing \`file:line\`. Concerns without a valid citation are discarded.`;

export function buildPrompt(bundle: EvidenceBundle): string {
  const { citable, ...rest } = bundle;
  return `${SYSTEM}

Package: ${bundle.package} ${bundle.change.from ?? "∅"} → ${bundle.change.to ?? "∅"} (${bundle.change.bump})
Citable refs: ${citable.slice(0, 200).join(", ")}

Evidence bundle (JSON):
\`\`\`json
${JSON.stringify(rest, null, 1)}
\`\`\``;
}

export const retryPrompt = (error: string) =>
  `Your previous reply was rejected: ${error}\nReply again with exactly one fenced \`\`\`json block in the required shape, citing only refs from the bundle or existing file:line locations.`;
