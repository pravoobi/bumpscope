import type { PackageManager } from "../types";

export interface NormalizedLockfile {
  packageManager: PackageManager;
  /** package name → installed versions */
  versions: Map<string, Set<string>>;
  /** package name → names of packages it depends on (merged across versions) */
  edges: Map<string, Set<string>>;
}

export function emptyLockfile(pm: PackageManager): NormalizedLockfile {
  return { packageManager: pm, versions: new Map(), edges: new Map() };
}
export function addVersion(l: NormalizedLockfile, name: string, version: string): void {
  let s = l.versions.get(name);
  if (!s) l.versions.set(name, (s = new Set()));
  s.add(version);
}
export function addEdge(l: NormalizedLockfile, from: string, to: string): void {
  let s = l.edges.get(from);
  if (!s) l.edges.set(from, (s = new Set()));
  s.add(to);
}
