import type { RouteRef } from "./types";

/** Syntax-independent route tree (object routes and <Route> elements both lower to this). */
export interface RouteDef {
  path?: string;
  index: boolean;
  /** Source file of the component rendered for this route (undefined when inline / unknown). */
  target?: string;
  children: RouteDef[];
}

export function joinPaths(prefix: string, path: string | undefined): string {
  if (path === undefined || path === "") return prefix || "/";
  const joined = path.startsWith("/") ? path : `${prefix === "/" ? "" : prefix}/${path}`;
  const out = joined.replace(/\/{2,}/g, "/");
  return out.length > 1 ? out.replace(/\/$/, "") : out;
}

export function emitRoutes(defs: RouteDef[], file: string, prefix = "/", layouts: string[] = [], out: RouteRef[] = []): RouteRef[] {
  for (const d of defs) {
    const full = joinPaths(prefix, d.path);
    const hasOwnPath = d.path !== undefined || d.index;
    const target = d.target ?? file;
    if (hasOwnPath && (d.target || !d.children.length)) out.push({ path: full, file: target, source: "config" });
    // Everything under a layout is also affected by changes in the layout's file.
    const nextLayouts = d.target && d.children.length && d.target !== file ? [...layouts, d.target] : layouts;
    if (hasOwnPath && !d.children.length) for (const l of layouts) out.push({ path: full, file: l, source: "config" });
    emitRoutes(d.children, file, full, nextLayouts, out);
    if (d.children.length && d.target && hasOwnPath) for (const l of layouts) out.push({ path: full, file: l, source: "config" });
  }
  return out;
}

/** `// @bumpscope-route /settings/billing` anywhere in a file. */
export function annotationRoutes(files: Map<string, string>): RouteRef[] {
  const out: RouteRef[] = [];
  const re = /@bumpscope-route\s+(\/\S*)/g;
  for (const [file, text] of files) {
    if (!text.includes("@bumpscope-route")) continue;
    for (const m of text.matchAll(re)) out.push({ path: m[1]!, file, source: "annotation" });
  }
  return out;
}

export function dedupeRoutes(routes: RouteRef[]): RouteRef[] {
  const seen = new Map<string, RouteRef>();
  for (const r of routes) seen.set(`${r.path}\0${r.file}`, r);
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || a.file.localeCompare(b.file));
}
