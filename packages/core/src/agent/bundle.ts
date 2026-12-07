import type { Finding, PackageChange, PackageIntel, UsageSite } from "../types";
import { severityRank } from "../util";
import { redact } from "./redact";
import type { EvidenceBundle } from "./types";

const MAX_SITES = 50;
const MAX_API = 30;
const MAX_EXCERPT = 4000;
const short = (v: unknown) => { const s = JSON.stringify(v); return s && s.length > 300 ? s.slice(0, 297) + "…" : v; };

/**
 * Top `limit` packages by deterministic severity, plus every `unknown` finding that has usage.
 * Dev tooling and info-only packages are not worth an agent's time.
 */
export function selectCandidates(findings: Finding[], limit: number): string[] {
  const byPkg = new Map<string, Finding[]>();
  for (const f of findings) if (f.rule !== "dev-only" && f.package !== "(bundle)") (byPkg.get(f.package) ?? byPkg.set(f.package, []).get(f.package)!).push(f);
  const ranked = [...byPkg].map(([pkg, fs]) => ({
    pkg,
    rank: Math.max(...fs.map((f) => (f.severity === "unknown" ? -1 : severityRank(f.severity)))),
    routes: new Set(fs.flatMap((f) => f.affectedRoutes.map((r) => r.path))).size,
    unknownWithUsage: fs.some((f) => f.severity === "unknown" && f.affectedComponents.length > 0),
    onlyInfo: fs.every((f) => f.severity === "info"),
  }));
  const eligible = ranked.filter((r) => !r.onlyInfo).sort((a, b) => b.rank - a.rank || b.routes - a.routes || a.pkg.localeCompare(b.pkg));
  const chosen = new Set(eligible.slice(0, limit).map((r) => r.pkg));
  for (const r of eligible) if (r.unknownWithUsage) chosen.add(r.pkg);
  return eligible.filter((r) => chosen.has(r.pkg)).map((r) => r.pkg);
}

export function buildBundle(pkg: string, change: PackageChange, findings: Finding[], usages: UsageSite[], intel?: PackageIntel): EvidenceBundle {
  const mine = findings.filter((f) => f.package === pkg);
  const sites = usages.slice(0, MAX_SITES);
  const byFile = new Map<string, EvidenceBundle["usages"][number]["sites"]>();
  for (const u of sites) (byFile.get(u.file) ?? byFile.set(u.file, []).get(u.file)!).push({ line: u.line, symbol: u.symbol, kind: u.kind, ...(u.propsUsed ? { props: u.propsUsed } : {}) });
  const routes = [...new Set(mine.flatMap((f) => f.affectedRoutes.map((r) => r.path)))].sort();

  const bundle: EvidenceBundle = {
    package: pkg,
    change: { from: change.from, to: change.to, bump: change.bump, direct: change.direct, dependencyType: change.dependencyType },
    severity: mine.reduce<Finding["severity"]>((m, f) => (f.severity !== "unknown" && severityRank(f.severity) > severityRank(m) ? f.severity : m), "unknown"),
    findings: mine.map((f) => ({
      id: f.id, rule: f.rule, severity: f.severity, title: f.title, global: f.global, routes: f.affectedRoutes.map((r) => r.path),
      evidence: f.evidence.map((e) => ({ type: e.type, ref: e.ref, text: e.text })),
    })),
    usages: [...byFile].map(([file, s]) => ({ file, sites: s })),
    routes,
    api: (intel?.api ?? []).slice(0, MAX_API).map((a) => ({ entry: a.entry, symbol: a.symbol, kind: a.kind, detail: a.detail })),
    manifest: (intel?.manifest ?? []).map((m) => ({ field: m.field, before: short(m.before), after: short(m.after) })),
    tokens: (intel?.tokens ?? []).slice(0, 30).map((t) => ({ token: t.token, kind: t.kind, before: t.before, after: t.after })),
    ...(intel?.changelog ? { changelog: { excerpt: intel.changelog.excerpt.slice(0, MAX_EXCERPT), breakingLines: intel.changelog.breakingLines.slice(0, 20) } } : {}),
    citable: [],
  };
  bundle.citable = [...new Set([...mine.flatMap((f) => f.evidence.map((e) => e.ref)), ...sites.map((u) => `${u.file}:${u.line}`)])];
  // Redact every string that leaves the machine.
  return JSON.parse(redact(JSON.stringify(bundle))) as EvidenceBundle;
}

/** `file:line` that exists in the analyzed source, or an evidence ref of the bundle. */
export function citationChecker(bundle: EvidenceBundle, files: Map<string, string>): (c: string) => boolean {
  const refs = new Set(bundle.citable);
  const lineCount = new Map<string, number>();
  return (c) => {
    const cite = c.trim();
    if (refs.has(cite)) return true;
    const m = /^(.+?):(\d+)(?:-\d+)?$/.exec(cite);
    if (!m) return false;
    const text = files.get(m[1]!.replace(/^\.\//, ""));
    if (text === undefined) return false;
    const n = lineCount.get(m[1]!) ?? lineCount.set(m[1]!, text.split("\n").length).get(m[1]!)!;
    return Number(m[2]) >= 1 && Number(m[2]) <= n;
  };
}
