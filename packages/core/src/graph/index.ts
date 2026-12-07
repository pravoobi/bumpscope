import type { RouteRef, UsageSite } from "../types";

export const MAX_DEPTH = 50;

export type ModuleGraph = Map<string, string[]>;

export function reverseGraph(graph: ModuleGraph): Map<string, string[]> {
  const rev = new Map<string, string[]>();
  for (const [from, tos] of graph) for (const to of tos) (rev.get(to) ?? rev.set(to, []).get(to)!).push(from);
  for (const list of rev.values()) list.sort();
  return rev;
}

export interface RouteHit {
  route: RouteRef;
  /** usage file → … → route file */
  chain: string[];
}

/**
 * Reverse BFS from `start` to every route file reachable through importers.
 * Shortest chain per route; search does not continue past a route file. Depth capped at MAX_DEPTH (cycles are safe).
 */
export function routesReaching(start: string, rev: Map<string, string[]>, routesByFile: Map<string, RouteRef[]>): RouteHit[] {
  const hits: RouteHit[] = [];
  const parent = new Map<string, string | undefined>([[start, undefined]]);
  let frontier = [start];
  for (let depth = 0; frontier.length && depth <= MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const file of frontier) {
      const routes = routesByFile.get(file);
      if (routes) {
        const chain: string[] = [];
        for (let f: string | undefined = file; f !== undefined; f = parent.get(f)) chain.unshift(f);
        chain.reverse(); // usage file first … route file last
        for (const route of routes) hits.push({ route, chain });
        continue;
      }
      for (const importer of rev.get(file) ?? []) {
        if (parent.has(importer)) continue;
        parent.set(importer, file);
        next.push(importer);
      }
    }
    frontier = next;
  }
  return hits;
}

/** Files reachable from `entries` without passing through a route file: app shell, providers, root layout. */
export function globalFiles(graph: ModuleGraph, entries: string[], routeFiles: Set<string>): Set<string> {
  const seen = new Set<string>();
  const queue = entries.filter((e) => graph.has(e));
  for (const e of queue) seen.add(e);
  for (let i = 0; i < queue.length; i++) {
    for (const dep of graph.get(queue[i]!) ?? []) {
      if (seen.has(dep) || routeFiles.has(dep)) continue;
      seen.add(dep);
      queue.push(dep);
    }
  }
  return seen;
}

export interface UsageImpact {
  routes: RouteRef[];
  chains: string[][];
  global: boolean;
}

export interface ImpactIndex {
  of(usage: UsageSite): UsageImpact;
}

export function buildImpactIndex(graph: ModuleGraph, routes: RouteRef[], globals: Set<string>): ImpactIndex {
  const rev = reverseGraph(graph);
  const routesByFile = new Map<string, RouteRef[]>();
  for (const r of routes) (routesByFile.get(r.file) ?? routesByFile.set(r.file, []).get(r.file)!).push(r);
  const cache = new Map<string, UsageImpact>();
  return {
    of(usage) {
      let hit = cache.get(usage.file);
      if (!hit) {
        const hits = routesReaching(usage.file, rev, routesByFile);
        const byPath = new Map<string, RouteRef>();
        for (const h of hits) byPath.set(h.route.path, h.route);
        hit = { routes: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)), chains: hits.map((h) => h.chain), global: globals.has(usage.file) };
        cache.set(usage.file, hit);
      }
      return hit;
    },
  };
}
