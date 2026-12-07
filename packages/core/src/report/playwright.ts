import type { Config } from "../config/schema";
import type { Report, Severity } from "../types";

export interface PlaywrightSelection {
  /** True when a global finding can affect every route: narrowing the E2E run is not safe. */
  runAll: boolean;
  routes: { path: string; severity: Severity; tags: string[] }[];
  /** Unique tags to run. */
  tags: string[];
  /** Regex for `playwright test --grep`; empty when `runAll` or nothing is affected. */
  grep: string;
  /** Why the selection is what it is. */
  reason: string;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Convention: a test titled `... @route:/reports` covers /reports. `tags` config adds more tags per route. */
export function routeTags(path: string, config: Pick<Config, "tags">): string[] {
  return [...new Set([`@route:${path}`, ...(config.tags[path] ?? [])])];
}

/**
 * Routes with at least a low-severity finding are selected. Info-only routes are left out.
 * If any finding is global (app shell, providers, critical package) the selection is "run everything".
 */
export function playwrightSelection(report: Report, config: Pick<Config, "tags">): PlaywrightSelection {
  const relevant = report.routes.filter((r) => r.maxSeverity !== "info");
  const routes = relevant.map((r) => ({ path: r.route.path, severity: r.maxSeverity, tags: routeTags(r.route.path, config) }));
  const globalFindings = report.findings.filter((f) => f.global && f.severity !== "info");
  const tags = [...new Set(routes.flatMap((r) => r.tags))].sort();

  if (globalFindings.length) {
    return { runAll: true, routes, tags, grep: "", reason: `${globalFindings.length} global finding(s) can affect every route; run the full E2E suite.` };
  }
  return {
    runAll: false,
    routes,
    tags,
    grep: tags.map(escapeRegex).join("|"),
    reason: routes.length ? `${routes.length} route(s) affected` : "no routes with findings above info",
  };
}
