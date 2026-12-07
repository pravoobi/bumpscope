import type { Config } from "../config/schema";
import type { Evidence, Finding, Report, RoutePerfDelta, RouteRef } from "../types";
import { stableId } from "../util";
import { chunkSize, sizeBasis, type BuildChunk, type BuildStats } from "./stats";

const kb = (bytes: number) => Math.round((bytes / 1024) * 100) / 100;
const pct = (before: number, after: number) => (before > 0 ? Math.round(((after - before) / before) * 1000) / 10 : after > 0 ? 100 : 0);
const sign = (n: number) => (n >= 0 ? `+${n}` : `${n}`);

export interface PerfComparison {
  perf: NonNullable<Report["perf"]>;
  routePerf: Map<string, RoutePerfDelta>;
  findings: Finding[];
  notes: string[];
}

/** Chunks a route costs: lazy chunks holding its files plus their non-initial static dependencies. Entry-bundled files cost nothing extra. */
function routeCost(stats: BuildStats, files: string[], basis: "gzip" | "raw"): { bytes: number; lazy: boolean } {
  const byId = new Map(stats.chunks.map((c) => [c.id, c]));
  const picked = new Set<string>();
  const add = (c: BuildChunk) => {
    if (picked.has(c.id) || c.initial) return;
    picked.add(c.id);
    for (const dep of c.staticImports) { const d = byId.get(dep); if (d) add(d); }
  };
  for (const f of files) for (const c of stats.chunks) if (!c.initial && c.modules.includes(f)) add(c);
  let bytes = 0;
  for (const id of picked) bytes += chunkSize(byId.get(id)!, basis);
  return { bytes, lazy: picked.size > 0 };
}

const totalOf = (s: BuildStats, basis: "gzip" | "raw") => s.chunks.reduce((n, c) => n + chunkSize(c, basis), 0);

function duplicates(s: BuildStats): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [name, copies] of s.packages) if (copies.size > 1) out.set(name, [...copies.values()].map((c) => c.label).sort());
  return out;
}

/** Exceeded when over the absolute budget, or over the relative one and at least 1 KB (so a 40-byte route cannot trip a percentage). */
const over = (deltaKb: number, deltaPct: number, budgetKb: number, budgetPct: number) => deltaKb > budgetKb || (deltaPct > budgetPct && deltaKb >= 1);

export function comparePerf(base: BuildStats, head: BuildStats, routes: RouteRef[], config: Pick<Config, "perf">): PerfComparison {
  const b = config.perf.budgets;
  const basis = sizeBasis(base, head);
  const notes: string[] = [];
  if (basis === "raw") notes.push("Built files were not found next to the stats, so sizes are raw (uncompressed) bytes; budgets still apply but are conservative.");
  const exceeded: string[] = [];
  const findings: Finding[] = [];

  const before = kb(totalOf(base, basis));
  const after = kb(totalOf(head, basis));
  const totalDeltaKb = Math.round((after - before) * 100) / 100;
  const totalDeltaPct = pct(before, after);

  // Package movers (only when stats list module sizes on both sides).
  const names = new Set([...base.packageBytes.keys(), ...head.packageBytes.keys()]);
  const movers = [...names]
    .map((p) => ({ package: p, deltaKb: kb((head.packageBytes.get(p) ?? 0) - (base.packageBytes.get(p) ?? 0)) }))
    .filter((m) => Math.abs(m.deltaKb) >= 1)
    .sort((x, y) => Math.abs(y.deltaKb) - Math.abs(x.deltaKb))
    .slice(0, 5);
  const moverEvidence: Evidence[] = movers.length ? [{ type: "perf", ref: "perf:movers", text: `largest package changes (raw): ${movers.map((m) => `${m.package} ${sign(m.deltaKb)} KB`).join(", ")}` }] : [];

  const mk = (rule: string, key: string, title: string, evidence: Evidence[], route?: RouteRef, pkg = "(bundle)"): Finding => ({
    id: stableId(pkg, key, "", rule), package: pkg, rule, severity: "high", confidence: "high", title,
    affectedRoutes: route ? [route] : [], affectedComponents: [], global: !route, evidence,
  });
  const sizeEvidence = (label: string, bf: number, af: number, d: number, p: number): Evidence => ({ type: "perf", ref: `perf:${label}`, text: `${label}: ${bf} KB → ${af} KB (${sign(d)} KB, ${sign(p)}%, ${basis})` });

  if (over(totalDeltaKb, totalDeltaPct, b.totalGzipDeltaKb, b.totalGzipDeltaPct)) {
    exceeded.push("total");
    findings.push(mk("perf-budget-exceeded", "total", `Bundle grew ${sign(totalDeltaKb)} KB (${sign(totalDeltaPct)}%), over budget (${b.totalGzipDeltaKb} KB / ${b.totalGzipDeltaPct}%)`, [sizeEvidence("total", before, after, totalDeltaKb, totalDeltaPct), ...moverEvidence]));
  }

  // Per route (paths with several files, e.g. page + layouts, are costed together).
  const filesByPath = new Map<string, { route: RouteRef; files: string[] }>();
  for (const r of routes) {
    const e = filesByPath.get(r.path) ?? filesByPath.set(r.path, { route: r, files: [] }).get(r.path)!;
    e.files.push(r.file);
  }
  const routePerf = new Map<string, RoutePerfDelta>();
  let bundledInEntry = 0;
  for (const [p, { route, files }] of [...filesByPath].sort((x, y) => x[0].localeCompare(y[0]))) {
    const bc = routeCost(base, files, basis);
    const ac = routeCost(head, files, basis);
    if (!bc.lazy && !ac.lazy) { bundledInEntry++; continue; }
    const bf = kb(bc.bytes), af = kb(ac.bytes);
    const d = Math.round((af - bf) * 100) / 100, dp = pct(bf, af);
    const isOver = over(d, dp, b.routeGzipDeltaKb, b.routeGzipDeltaPct);
    routePerf.set(p, { gzipBeforeKb: bf, gzipAfterKb: af, deltaKb: d, deltaPct: dp, overBudget: isOver });
    if (isOver) {
      exceeded.push(`route:${p}`);
      findings.push(mk("perf-budget-exceeded", `route:${p}`, `Route ${p} grew ${sign(d)} KB (${sign(dp)}%), over budget (${b.routeGzipDeltaKb} KB / ${b.routeGzipDeltaPct}%)`, [sizeEvidence(`route ${p}`, bf, af, d, dp), ...moverEvidence], route));
    }
  }
  if (bundledInEntry) notes.push(`${bundledInEntry} route(s) are bundled into the entry chunk (not lazy-loaded): their cost shows only in the total.`);
  if (base.format === "vite" || head.format === "vite") notes.push(...head.notes.filter((n) => n.startsWith("Vite")));

  // Duplicates.
  const dupAfter = duplicates(head), dupBefore = duplicates(base);
  const newDuplicates = [...dupAfter.keys()].filter((n) => !dupBefore.has(n) || dupAfter.get(n)!.length > dupBefore.get(n)!.length).sort();
  if (newDuplicates.length > b.newDuplicatePackages) {
    exceeded.push(...newDuplicates.map((n) => `duplicate:${n}`));
    for (const n of newDuplicates) {
      findings.push(mk("perf-budget-exceeded", `dup:${n}`, `${n} is bundled in ${dupAfter.get(n)!.length} versions (${dupAfter.get(n)!.join(", ")})`, [{ type: "perf", ref: `perf:duplicate:${n}`, text: `${n} versions in bundle: ${dupAfter.get(n)!.join(", ")}${dupBefore.has(n) ? `; base had ${dupBefore.get(n)!.join(", ")}` : "; not duplicated at base"}` }], undefined, n));
    }
  }

  return {
    perf: {
      totalDeltaKb, totalDeltaPct, totalBeforeKb: before, totalAfterKb: after, basis,
      duplicates: [...dupAfter].map(([name, versions]) => ({ name, versions })).sort((x, y) => x.name.localeCompare(y.name)),
      budgetsExceeded: exceeded, newDuplicates, movers,
    },
    routePerf,
    findings,
    notes,
  };
}
