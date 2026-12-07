import type { RouteRef, Finding, LighthouseRow, Report, RoutePerfDelta } from "../types";
import { comparePerf } from "./compare";
import { measureSide, shellRunner, type BuildDeps } from "./build";
import { compareLighthouse, loadablePaths, measureLighthouse, type LhSide, type LighthouseDeps } from "./lighthouse";

export * from "./stats";
export { comparePerf, type PerfComparison } from "./compare";
export { measureSide, installCommand, shellRunner, type CommandRunner, type BuildDeps } from "./build";
export { staticPerfHints } from "./hints";
export { compareLighthouse, loadablePaths, measureLighthouse, parseLighthouse, median, startServer, type LighthouseDeps, type ServerStarter, type ServerHandle, type LhSide, type LhMetrics } from "./lighthouse";

export interface PerfRunInput extends BuildDeps {
  base: string;
  head: string;
  routes: RouteRef[];
  baseStats?: string;
  headStats?: string;
  /** Affected route paths, most important first; Lighthouse measures the top `perf.lighthouse.topRoutes` of them. */
  rankedRoutes?: string[];
  lighthouse?: LighthouseDeps;
}

export interface PerfRunResult {
  perf?: Report["perf"];
  lighthouse?: LighthouseRow[];
  routePerf: Map<string, RoutePerfDelta>;
  findings: Finding[];
  notes: string[];
  /** false when either side could not be measured. */
  complete: boolean;
}

/** Measure base and head (sequentially: builds are CPU and memory heavy) and compare against the budgets. */
export async function runPerf(input: PerfRunInput): Promise<PerfRunResult> {
  const notes: string[] = [];
  const lhCfg = input.config.perf.lighthouse;
  const lhSides: Partial<Record<"base" | "head", LhSide>> = {};
  let lhPaths: { route: string; url: string }[] = [];
  if (lhCfg.enabled) {
    const ranked = input.rankedRoutes?.length ? input.rankedRoutes : [...new Set(input.routes.map((r) => r.path))];
    const picked = loadablePaths(ranked, lhCfg.paths, lhCfg.topRoutes);
    lhPaths = picked.paths;
    if (picked.skipped.length) notes.push(`Lighthouse skipped route(s) with parameters or wildcards: ${picked.skipped.slice(0, 5).join(", ")}${picked.skipped.length > 5 ? ", …" : ""} (map them in perf.lighthouse.paths).`);
    if (!lhPaths.length) notes.push("Lighthouse: no affected route can be opened as a URL; nothing was measured.");
  }
  const lhEnabled = lhCfg.enabled && lhPaths.length > 0;
  const afterBuild = (label: "base" | "head") =>
    lhEnabled
      ? async (root: string) => {
          const r = await measureLighthouse({ root, label, config: input.config, paths: lhPaths, run: input.run ?? shellRunner, log: input.log, deps: input.lighthouse });
          if (r.side) lhSides[label] = r.side;
          notes.push(...r.notes);
        }
      : undefined;

  const base = await measureSide({ label: "base", ref: input.base, statsFile: input.baseStats, afterBuild: afterBuild("base") }, input);
  const head = await measureSide({ label: "head", ref: input.head, statsFile: input.headStats, afterBuild: afterBuild("head") }, input);
  notes.push(...base.notes, ...head.notes);
  if (lhEnabled && (input.baseStats || input.headStats)) notes.push("Lighthouse needs a build of each side; a side given as --base-stats/--head-stats was not measured.");

  let lighthouse: LighthouseRow[] | undefined;
  const findings: Finding[] = [];
  let lhIncomplete = false;
  if (lhEnabled) {
    if (lhSides.base && lhSides.head) {
      const c = compareLighthouse(lhSides.base, lhSides.head, input.routes, input.config);
      lighthouse = c.rows;
      findings.push(...c.findings);
      notes.push(...c.notes);
    } else {
      lhIncomplete = true;
      notes.push("Lighthouse diff skipped: could not measure both base and head.");
    }
  }

  if (!base.stats || !head.stats) {
    notes.push("Performance diff skipped: could not measure both base and head.");
    return { lighthouse, routePerf: new Map(), findings, notes: [...new Set(notes)], complete: false };
  }
  const cmp = comparePerf(base.stats, head.stats, input.routes, input.config);
  notes.push(...cmp.notes);
  return { perf: cmp.perf, lighthouse, routePerf: cmp.routePerf, findings: [...cmp.findings, ...findings], notes: [...new Set(notes)], complete: !lhIncomplete };
}
