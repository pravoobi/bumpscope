import { parse } from "yaml";
import { addEdge, addVersion, emptyLockfile, type NormalizedLockfile } from "./types";

interface PnpmEntry {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

/** Split a pnpm package key (v5 `/a/1.0.0`, v6 `/a@1.0.0(peer)`, v9 `a@1.0.0(peer)`) into name + version. */
export function parsePnpmKey(rawKey: string): { name: string; version: string } | undefined {
  let key = rawKey.replace(/^\//, "");
  const paren = key.indexOf("(");
  if (paren > 0) key = key.slice(0, paren);
  // v5: name/version[_peerhash]. The version segment has no "@" (v6/v9 `scope/3d@1.0.0` must not match).
  const v5 = /^(.+?)\/(\d[^/_@]*)(?:_[^/]*)?$/.exec(key);
  if (v5) return { name: v5[1]!, version: v5[2]! };
  const at = key.lastIndexOf("@");
  if (at > 0) return { name: key.slice(0, at), version: key.slice(at + 1) };
  return undefined;
}

export function parsePnpmLock(text: string): NormalizedLockfile {
  const lock = emptyLockfile("pnpm");
  const doc = parse(text) as { packages?: Record<string, PnpmEntry>; snapshots?: Record<string, PnpmEntry> };
  // v9 keeps edges in `snapshots`; v5/v6 keep them in `packages`.
  const entries = doc.snapshots ?? doc.packages ?? {};
  for (const [key, entry] of Object.entries(entries)) {
    const id = parsePnpmKey(key);
    if (!id) continue;
    addVersion(lock, id.name, id.version);
    for (const dep of Object.keys({ ...entry?.dependencies, ...entry?.optionalDependencies })) addEdge(lock, id.name, dep);
  }
  // v9 `packages` may list versions that have no snapshot (rare); make sure they are present.
  if (doc.snapshots && doc.packages) {
    for (const key of Object.keys(doc.packages)) {
      const id = parsePnpmKey(key);
      if (id) addVersion(lock, id.name, id.version);
    }
  }
  return lock;
}
