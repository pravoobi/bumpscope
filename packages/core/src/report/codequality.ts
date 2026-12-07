import type { Finding, Severity } from "../types";
import { stableId } from "../util";

type GlSeverity = "info" | "minor" | "major" | "critical" | "blocker";
const MAP: Record<Severity, GlSeverity> = { critical: "critical", high: "major", medium: "minor", low: "info", info: "info", unknown: "minor" };

export interface CodeQualityEntry {
  description: string;
  check_name: string;
  fingerprint: string;
  severity: GlSeverity;
  location: { path: string; lines: { begin: number } };
}

const LOC = /^(.+):(\d+)$/;

/** GitLab Code Quality report (`gl-code-quality-report.json`): one entry per finding, located at its first usage site. */
export function renderCodeQuality(findings: Finding[]): string {
  const entries: CodeQualityEntry[] = findings.map((f) => {
    const loc = f.evidence.map((e) => LOC.exec(e.ref)).find(Boolean);
    const path = loc?.[1] ?? "package.json";
    const line = loc ? Number(loc[2]) : 1;
    return {
      description: `[bumpscope] ${f.title}`,
      check_name: f.rule,
      fingerprint: stableId(f.id, path, String(line)),
      severity: MAP[f.severity],
      location: { path, lines: { begin: line } },
    };
  });
  return JSON.stringify(entries, null, 2) + "\n";
}
