import type { Report } from "../types";

const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

const ms = (v: { before: number; after: number }) => `${v.before} → ${v.after} ms (${sign(Math.round(v.after - v.before))})`;

function lighthouseLines(report: Report): string[] {
  const rows = report.lighthouse;
  if (!rows?.length) return [];
  const head = `Lighthouse (median of ${rows[0]!.runs} run(s), lab data):`;
  return [head, ...rows.map((r) => `  ${r.route}: LCP ${ms(r.lcpMs)}, TBT ${ms(r.tbtMs)}, CLS ${r.cls.before} → ${r.cls.after}${r.overBudget.length ? `  OVER BUDGET: ${r.overBudget.join(", ")}` : ""}`)];
}

function lighthouseMarkdown(report: Report): string[] {
  const rows = report.lighthouse;
  if (!rows?.length) return [];
  const out = [`**Lighthouse** (median of ${rows[0]!.runs} run(s); lab data is noisy)`, "", "| Route | LCP | TBT | CLS | |", "|---|---|---|---|---|"];
  for (const r of rows) out.push(`| \`${r.route}\` | ${ms(r.lcpMs)} | ${ms(r.tbtMs)} | ${r.cls.before} → ${r.cls.after} | ${r.overBudget.length ? `⚠ ${r.overBudget.join(", ")}` : ""} |`);
  out.push("");
  return out;
}

/** Plain-text summary of the bundle diff (empty when `--perf` did not run). */
export function perfSummary(report: Report): string[] {
  const p = report.perf;
  if (!p) return lighthouseLines(report);
  const unit = p.basis === "gzip" ? "KB gzip" : "KB raw";
  const lines = [`Bundle: ${p.totalBeforeKb} → ${p.totalAfterKb} ${unit} (${sign(p.totalDeltaKb)} KB, ${sign(p.totalDeltaPct)}%)${p.budgetsExceeded.length ? `  OVER BUDGET: ${p.budgetsExceeded.join(", ")}` : ""}`];
  const routes = report.routes.filter((r) => r.perf && (r.perf.deltaKb !== 0 || r.perf.overBudget));
  for (const r of routes.slice(0, 10)) lines.push(`  ${r.route.path}: ${r.perf!.gzipBeforeKb} → ${r.perf!.gzipAfterKb} KB (${sign(r.perf!.deltaKb)} KB, ${sign(r.perf!.deltaPct)}%)${r.perf!.overBudget ? " over budget" : ""}`);
  if (p.movers.length) lines.push(`  largest package changes: ${p.movers.map((m) => `${m.package} ${sign(m.deltaKb)} KB`).join(", ")}`);
  if (p.duplicates.length) lines.push(`  duplicated packages: ${p.duplicates.map((d) => `${d.name} (${d.versions.join(", ")})`).join("; ")}`);
  lines.push(...lighthouseLines(report));
  return lines;
}

export function perfMarkdown(report: Report): string[] {
  const p = report.perf;
  if (!p) return report.lighthouse?.length ? ["### Performance", "", ...lighthouseMarkdown(report)] : [];
  const unit = p.basis === "gzip" ? "gzip" : "raw";
  const out = ["### Performance", "", `**Bundle** ${p.totalBeforeKb} → ${p.totalAfterKb} KB ${unit} (${sign(p.totalDeltaKb)} KB, ${sign(p.totalDeltaPct)}%)${p.budgetsExceeded.length ? " · **over budget**" : ""}`, ""];
  const routes = report.routes.filter((r) => r.perf && (r.perf.deltaKb !== 0 || r.perf.overBudget));
  if (routes.length) {
    out.push("| Route | Before | After | Δ | |", "|---|---|---|---|---|");
    for (const r of routes.slice(0, 15)) out.push(`| \`${r.route.path}\` | ${r.perf!.gzipBeforeKb} KB | ${r.perf!.gzipAfterKb} KB | ${sign(r.perf!.deltaKb)} KB (${sign(r.perf!.deltaPct)}%) | ${r.perf!.overBudget ? "⚠ over budget" : ""} |`);
    out.push("");
  }
  if (p.movers.length) out.push(`Largest package changes: ${p.movers.map((m) => `\`${m.package}\` ${sign(m.deltaKb)} KB`).join(", ")}`, "");
  if (p.duplicates.length) out.push(`Duplicated packages: ${p.duplicates.map((d) => `\`${d.name}\` (${d.versions.join(", ")})`).join("; ")}`, "");
  out.push(...lighthouseMarkdown(report));
  return out;
}
