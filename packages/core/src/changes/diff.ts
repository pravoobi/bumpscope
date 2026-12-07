import semver from "semver";
import type { BumpKind } from "../types";
import type { NormalizedLockfile } from "../lockfiles";

export interface VersionDelta {
  name: string;
  from?: string;
  to?: string;
}

const byVersion = (a: string, b: string) => (semver.valid(a) && semver.valid(b) ? semver.compare(a, b) : a.localeCompare(b));
const majorOf = (v: string) => semver.major(semver.coerce(v) ?? "0.0.0");

/**
 * Compare two name→versions maps. Where a package has several installed versions,
 * removed and added versions are paired by major first, then in ascending order;
 * leftovers become `added` / `removed`.
 */
export function diffVersions(base: Map<string, Set<string>>, head: Map<string, Set<string>>): VersionDelta[] {
  const out: VersionDelta[] = [];
  for (const name of new Set([...base.keys(), ...head.keys()])) {
    const b = base.get(name) ?? new Set<string>();
    const h = head.get(name) ?? new Set<string>();
    const removed = [...b].filter((v) => !h.has(v)).sort(byVersion);
    const added = [...h].filter((v) => !b.has(v)).sort(byVersion);
    if (!removed.length && !added.length) continue;

    const unpairedRemoved = [...removed];
    const unpairedAdded: string[] = [];
    for (const a of added) {
      const i = unpairedRemoved.findIndex((r) => majorOf(r) === majorOf(a));
      if (i >= 0) out.push({ name, from: unpairedRemoved.splice(i, 1)[0], to: a });
      else unpairedAdded.push(a);
    }
    while (unpairedRemoved.length && unpairedAdded.length) {
      out.push({ name, from: unpairedRemoved.shift(), to: unpairedAdded.shift() });
    }
    for (const r of unpairedRemoved) out.push({ name, from: r });
    for (const a of unpairedAdded) out.push({ name, to: a });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name) || (x.to ?? "").localeCompare(y.to ?? ""));
}

export function classifyBump(from?: string, to?: string): BumpKind | undefined {
  if (!from && to) return "added";
  if (from && !to) return "removed";
  if (!from || !to) return undefined;
  const f = semver.valid(from) ?? semver.valid(semver.coerce(from));
  const t = semver.valid(to) ?? semver.valid(semver.coerce(to));
  if (!f || !t) return "replaced";
  const d = semver.diff(f, t);
  switch (d) {
    case "major": return "major";
    case "minor": return "minor";
    case "patch": return "patch";
    case "premajor":
    case "preminor":
    case "prepatch":
    case "prerelease":
    case "release": return "prerelease";
    default: return undefined;
  }
}

/** Up to `limit` shortest paths from a direct dependency to `target` (excluded paths of length 1). */
export function introducedByPaths(lock: NormalizedLockfile, roots: Set<string>, target: string, limit = 3): string[][] {
  const reverse = new Map<string, string[]>();
  for (const [from, tos] of lock.edges) for (const to of tos) (reverse.get(to) ?? reverse.set(to, []).get(to)!).push(from);

  const next = new Map<string, string>(); // node → the node one step closer to target
  const queue = [target];
  const seen = new Set([target]);
  const paths: string[][] = [];
  for (let i = 0; i < queue.length && paths.length < limit; i++) {
    const node = queue[i]!;
    for (const parent of (reverse.get(node) ?? []).sort()) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      next.set(parent, node);
      if (roots.has(parent)) {
        const path = [parent];
        for (let n = parent; next.has(n); ) path.push((n = next.get(n)!));
        paths.push(path);
        if (paths.length >= limit) break;
      }
      queue.push(parent);
    }
  }
  return paths;
}
