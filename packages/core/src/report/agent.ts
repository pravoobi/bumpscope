import type { Finding } from "../types";

/** Plain-text lines for an agent annotation; the deterministic severity stays on the finding itself. */
export function agentLines(f: Finding): string[] {
  const a = f.agent;
  if (!a) return [];
  const lines = [`agent (${a.agent}) judges risk ${a.risk}; deterministic severity is ${f.severity}. ${a.rationale}`];
  for (const c of a.behaviouralConcerns) lines.push(`concern: ${c}`);
  for (const m of a.manualChecks) lines.push(`check${m.route ? ` ${m.route}` : ""}: ${m.steps.join(" → ")}`);
  lines.push(`cites: ${a.citations.join(", ")}`);
  return lines;
}

export function agentMarkdown(f: Finding): string {
  const a = f.agent;
  if (!a) return "";
  const parts = [`\n\n**Agent review** (${a.agent}, advisory): risk **${a.risk}**, deterministic severity **${f.severity}**\n\n${a.rationale.replace(/\r?\n/g, " ")}`];
  if (a.behaviouralConcerns.length) parts.push(a.behaviouralConcerns.map((c) => `- ${c.replace(/\r?\n/g, " ")}`).join("\n"));
  for (const m of a.manualChecks) parts.push(`Manual check${m.route ? ` for \`${m.route}\`` : ""}:\n${m.steps.map((s, i) => `${i + 1}. ${s.replace(/\r?\n/g, " ")}`).join("\n")}`);
  parts.push(`_Cites: ${a.citations.map((c) => `\`${c}\``).join(", ")}_`);
  return parts.join("\n\n");
}
