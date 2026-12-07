import { agentMarkdown } from "./agent";
import { perfMarkdown } from "./perf";
import type { Finding, Report } from "../types";
import { SEVERITY_ORDER } from "../util";

export const MARKER = "<!-- bumpscope:report -->";
export const MAX_MD_CHARS = 60_000;

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

function findingBlock(f: Finding): string {
  const ev = f.evidence.map((e) => `- \`${e.type}\` ${e.text}`).join("\n");
  const files = f.affectedComponents.length ? `\n\nFiles: ${f.affectedComponents.slice(0, 10).map((x) => `\`${x}\``).join(", ")}${f.affectedComponents.length > 10 ? ", …" : ""}` : "";
  const sb = f.storybookLinks?.length ? `\n\nStorybook: ${f.storybookLinks.map((l) => `[${l.replace(/^https?:\/\//, "")}](${l})`).join(", ")}` : "";
  return `<details><summary><b>${f.severity}</b> · ${esc(f.title)}</summary>\n\nRule \`${f.rule}\` · confidence ${f.confidence}${f.global ? " · global" : ""}\n\n${ev}${files}${sb}${agentMarkdown(f)}\n\n</details>`;
}

export function renderMarkdown(report: Report, maxChars = MAX_MD_CHARS): string {
  const head: string[] = [MARKER, "## bumpscope: upgrade impact focus list", ""];
  const counts = SEVERITY_ORDER.map((s) => [s, report.findings.filter((f) => f.severity === s).length] as const).filter(([, n]) => n);
  head.push(`${report.changeSet.changes.length} package change(s) · ${counts.map(([s, n]) => `${n} ${s}`).join(" · ") || "no findings"}`);
  head.push("", "_This is a verification focus list, not a safety verdict. Missing evidence is reported as unknown, never as safe._", "");
  if (!report.findings.length) head.push("No evidence found within supported surface.", "");

  head.push(...perfMarkdown(report));
  const byId = new Map(report.findings.map((f) => [f.id, f]));
  if (report.routes.length) {
    head.push("### Routes to verify", "");
    for (const r of report.routes.slice(0, 30)) {
      const items = r.findings.map((id) => byId.get(id)).filter((f): f is Finding => !!f).map((f) => "- **" + f.severity + "** " + esc(f.title) + (f.global ? " _(global)_" : ""));
      head.push("<details><summary><b>" + r.maxSeverity + "</b> · <code>" + esc(r.route.path) + "</code> · " + r.findings.length + " finding(s)</summary>", "", ...items.slice(0, 15), items.length > 15 ? "- …" + (items.length - 15) + " more" : "", "", "</details>", "");
    }
    if (report.routes.length > 30) head.push("_…" + (report.routes.length - 30) + " more route(s) in the full report._", "");
    head.push("### All findings", "");
  }
  const tail: string[] = ["", "### Coverage gaps", ...report.coverage.notes.map((n) => `- ${n}`)];
  if (!report.complete) tail.push("- **analysis incomplete**");
  const reserve = head.join("\n").length + tail.join("\n").length + 200;

  const blocks: string[] = [];
  let used = reserve, omitted = 0;
  for (const f of report.findings) {
    const b = findingBlock(f);
    if (used + b.length + 2 > maxChars) { omitted++; continue; }
    blocks.push(b);
    used += b.length + 2;
  }
  if (omitted) blocks.push(`_…${omitted} more finding(s) omitted to fit the comment size limit; see the full report artifact._`);
  return [...head, blocks.join("\n\n"), ...tail].join("\n");
}
