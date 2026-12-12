import path from "node:path";
import semver from "semver";
import type { GitService } from "../git";
import { LOCKFILE_NAMES, parseLockfile, type NormalizedLockfile, type PackageOrigin } from "../lockfiles";
import type { Config } from "../config/schema";
import type { ChangeSet, PackageChange, PackageManager } from "../types";
import { matchesAny } from "../util";
import { classifyBump, diffVersions, introducedByPaths, type VersionDelta } from "./diff";

type DepType = "prod" | "dev" | "peer" | "optional";
interface DirectDep { type: DepType; spec: string }

interface Snapshot {
  direct: Map<string, DirectDep>;
  lock?: NormalizedLockfile;
  lockFile?: string;
  lockError?: string;
  manifests: number;
}

const DEP_FIELDS: [string, DepType][] = [
  ["dependencies", "prod"],
  ["devDependencies", "dev"],
  ["optionalDependencies", "optional"],
  ["peerDependencies", "peer"],
];
const TYPE_PRIORITY: DepType[] = ["prod", "optional", "peer", "dev"];

async function snapshot(git: GitService, ref: string): Promise<Snapshot> {
  const files = await git.listFiles(ref);
  const manifests = files.filter((f) => path.posix.basename(f) === "package.json" && !f.includes("node_modules/"));
  const direct = new Map<string, DirectDep>();
  for (const m of manifests) {
    const text = await git.show(ref, m);
    if (!text) continue;
    let json: Record<string, unknown>;
    try { json = JSON.parse(text); } catch { continue; }
    for (const [field, type] of DEP_FIELDS) {
      for (const [name, spec] of Object.entries((json[field] ?? {}) as Record<string, string>)) {
        const prev = direct.get(name);
        if (!prev || TYPE_PRIORITY.indexOf(type) < TYPE_PRIORITY.indexOf(prev.type)) direct.set(name, { type, spec: String(spec) });
      }
    }
  }
  const snap: Snapshot = { direct, manifests: manifests.length };
  for (const name of LOCKFILE_NAMES) {
    if (!files.includes(name)) continue;
    snap.lockFile = name;
    try {
      const text = await git.show(ref, name);
      if (text !== undefined) snap.lock = parseLockfile(name, text);
    } catch (e) {
      snap.lockError = `${name}: ${(e as Error).message}`;
    }
    break;
  }
  return snap;
}

export interface DetectResult {
  changeSet: ChangeSet;
  /** Direct dependency names at head (all manifests); used for framework detection. */
  headDirect: Set<string>;
  /** Installed versions at head (name → versions), when a lockfile was parsed. */
  headVersions?: Map<string, Set<string>>;
  /** `name@version` → tarball URL / integrity from the base and head lockfiles. */
  origins: Map<string, PackageOrigin>;
  complete: boolean;
  notes: string[];
}

export async function detectChanges(git: GitService, config: Config, baseRef: string, headRef: string): Promise<DetectResult> {
  const [base, head] = await Promise.all([snapshot(git, baseRef), snapshot(git, headRef)]);
  const notes: string[] = [];
  let complete = true;

  const pm: PackageManager = head.lock?.packageManager ?? base.lock?.packageManager ?? "npm";
  let deltas: VersionDelta[];
  let source: "lockfile" | "package.json";

  if (base.lock && head.lock) {
    source = "lockfile";
    deltas = diffVersions(base.lock.versions, head.lock.versions);
  } else {
    source = "package.json";
    complete = false;
    for (const [label, s] of [["base", base], ["head", head]] as const) {
      if (s.lockError) notes.push(`Lockfile parse failed at ${label} (${s.lockError}).`);
      else if (!s.lock) notes.push(`No lockfile found at ${label}.`);
    }
    notes.push("Falling back to package.json ranges: transitive changes are not visible.");
    deltas = [];
    for (const name of new Set([...base.direct.keys(), ...head.direct.keys()])) {
      const from = base.direct.get(name)?.spec, to = head.direct.get(name)?.spec;
      if (from !== to) deltas.push({ name, from, to });
    }
    deltas.sort((a, b) => a.name.localeCompare(b.name));
  }

  const lockFor = (d: VersionDelta) => (d.to ? head.lock : base.lock);
  const snapFor = (d: VersionDelta) => (d.to ? head : base);
  const changes: PackageChange[] = [];
  for (const d of deltas) {
    let bump = classifyBump(d.from, d.to);
    const headSpec = head.direct.get(d.name)?.spec ?? "";
    const baseSpec = base.direct.get(d.name)?.spec ?? "";
    if (headSpec.startsWith("npm:") && headSpec !== baseSpec && d.from && d.to) bump = "replaced";
    if (!bump) continue;
    const s = snapFor(d);
    const dd = s.direct.get(d.name) ?? (d.to ? base : head).direct.get(d.name);
    const direct = !!s.direct.get(d.name);
    const lock = lockFor(d);
    changes.push({
      name: d.name,
      from: d.from,
      to: d.to,
      bump,
      direct,
      dependencyType: dd?.type,
      introducedBy: !direct && lock ? introducedByPaths(lock, new Set(s.direct.keys()), d.name) : [],
      advisoriesFixed: [],
      isComponentLibrary: config.componentLibraries.some((l) => l.package === d.name),
      isCritical: matchesAny(d.name, config.criticalPackages),
    });
  }

  if (source === "lockfile" && base.manifests === 0 && head.manifests === 0) {
    notes.push("No package.json found at either ref.");
    complete = false;
  }

  return {
    changeSet: { base: baseRef, head: headRef, packageManager: pm, changes },
    headDirect: new Set(head.direct.keys()),
    headVersions: head.lock?.versions,
    origins: new Map([...(base.lock?.origins ?? []), ...(head.lock?.origins ?? [])]),
    complete,
    notes,
  };
}

/** True when `semver` considers `v` a plain version (helper for reporters). */
export const isSemver = (v?: string) => !!v && !!semver.valid(v);
