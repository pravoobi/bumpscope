import type { Report, Severity } from "../types";
import { SEVERITY_ORDER } from "../util";
import { agentLines } from "./agent";
import { perfSummary } from "./perf";

const COLORS: Record<Severity, string> = {
  critical: "\x1b[1;31m", high: "\x1b[31m", medium: "\x1b[33m", low: "\x1b[36m", info: "\x1b[2m", unknown: "\x1b[35m",
};

export function renderTerminal(report: Report, opts: { color?: boolean; limit?: number } = {}): string {
  const c = (s: Severity, text: string) => (opts.color ? `${COLORS[s]}${text}\x1b[0m` : text);
  const lines: string[] = [];
  const { changes } = report.changeSet;
  const counts = SEVERITY_ORDER.map((s) => [s, report.findings.filter((f) => f.severity === s).length] as const).filter(([, n]) => n);

  lines.push(`bumpscope: ${changes.length} package change(s), ${report.findings.length} finding(s)  [${report.changeSet.packageManager}]`);
  lines.push(counts.length ? counts.map(([s, n]) => c(s, `${n} ${s}`)).join("  ") : "No evidence found within supported surface.");
  lines.push("");

  const limit = opts.limit ?? 25;
  const shown = report.findings.filter((f) => f.severity !== "info").slice(0, limit);
  for (const f of shown) {
    lines.push(`${c(f.severity, f.severity.toUpperCase().padEnd(8))} ${f.title}  (${f.rule}, ${f.confidence} confidence${f.global ? ", global" : ""})`);
    for (const e of f.evidence.slice(0, 3)) lines.push(`           ${e.type}: ${e.text}`);
    for (const l of agentLines(f)) lines.push(`           ${l}`);
  }
  if (report.routes.length) {
    lines.push("", "Routes to verify (top 10):");
    const w = Math.min(40, Math.max(...report.routes.slice(0, 10).map((r) => r.route.path.length)));
    for (const r of report.routes.slice(0, 10)) lines.push("  " + c(r.maxSeverity, r.maxSeverity.padEnd(8)) + " " + r.route.path.padEnd(w) + "  " + r.findings.length + " finding(s)  " + r.route.file);
    if (report.routes.length > 10) lines.push("  + " + (report.routes.length - 10) + " more route(s)");
  }
  const perf = perfSummary(report);
  if (perf.length) lines.push("", ...perf);
  const hidden = report.findings.length - shown.length;
  if (hidden > 0) lines.push(`\n+ ${hidden} more finding(s) (info or beyond limit); see the JSON/HTML report.`);

  lines.push("\nCoverage gaps:");
  if (!report.complete) lines.push("  - analysis incomplete");
  for (const n of report.coverage.notes) lines.push(`  - ${n}`);
  return lines.join("\n");
}
