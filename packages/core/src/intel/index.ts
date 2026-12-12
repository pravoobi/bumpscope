import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import semver from "semver";
import type { ComponentDetector } from "../adapter";
import type { PackageChange, PackageIntel } from "../types";
import { describeApi, diffApi } from "./apidiff";
import { extractChangelog } from "./changelog";
import { codeSize } from "./codesize";
import { resolveEntries, type Entry } from "./entries";
import { diffManifest } from "./manifest";
import { diffTokens, readTokens } from "./tokens";
import { mapLimit, type PackageSource } from "./source";

export * from "./source";
export * from "./registry";
export { describeApi, diffApi, type ApiSurface, type SymInfo } from "./apidiff";
export { resolveEntries } from "./entries";
export { diffManifest } from "./manifest";
export { extractChangelog } from "./changelog";
export { codeSize, type CodeSize } from "./codesize";
export * from "./tokens";

const INTEL_VERSION = 11;

/** `lodash` → `@types/lodash`; `@scope/pkg` → `@types/scope__pkg`. */
export const typesPackageName = (name: string) => `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`;

export interface IntelDeps {
  source: PackageSource;
  detector?: ComponentDetector;
  projectRoot: string;
  /** Directory for analysis cache (`.bumpscope/cache`). */
  cacheDir?: string;
  /** Design-token files (relative to the package root) to diff, per package name. */
  tokenFiles?: (name: string) => string[];
  /** Versions of `@types/<pkg>` the project itself has (from the change set), per package name. */
  typesFor?: (name: string) => { from?: string; to?: string } | undefined;
  /** Module specifiers the app imports for a package (`pkg/sub`); lets wildcard `exports` patterns be expanded for those subpaths. */
  usedEntries?: (name: string) => string[];
}

/** Extract this version's declared runtime dependencies (exact version, or the highest satisfying a range) so their types resolve per side. */
async function resolveDeps(pkg: Record<string, unknown>, source: PackageSource): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const entries = Object.entries((pkg.dependencies ?? {}) as Record<string, string>).filter(([, r]) => typeof r === "string" && !/^(?:workspace|file|link|git|https?):/.test(r)).slice(0, 25);
  await Promise.all(entries.map(async ([name, range]) => {
    const exact = semver.valid(range);
    const version = exact ?? (semver.validRange(range) ? await source.resolve?.(name, range) : undefined);
    const dir = version ? await source.fetch(name, version) : undefined;
    if (dir) out.set(name, dir);
  }));
  return out;
}

interface TypesSide { entries: Entry[]; name: string; version: string }

/** API entries from DefinitelyTyped for one side, renamed to the real package name. */
async function atTypesEntries(change: PackageChange, version: string, known: string | undefined, deps: IntelDeps): Promise<TypesSide | undefined> {
  const tName = typesPackageName(change.name);
  const sv = semver.parse(version);
  // A private package has no DefinitelyTyped entry, and asking the public registry for one would disclose its name.
  if (!sv || deps.source.isPrivate?.(change.name)) return undefined;
  // The project's own @types version if it has one; else the latest patch of the same major.minor, as DefinitelyTyped versions track the typed package.
  const resolved = known ?? (await deps.source.resolve?.(tName, `~${sv.major}.${sv.minor}.0`)) ?? `${sv.major}.${sv.minor}.0`;
  const dir = await deps.source.fetch(tName, resolved);
  if (!dir) return undefined;
  const res = resolveEntries(dir, readPkg(dir));
  if (!res.entries.length) return undefined;
  const entries = res.entries.map((e) => ({ ...e, entry: change.name + e.entry.slice(tName.length) }));
  return { entries, name: tName, version: resolved };
}
export interface IntelResult {
  intel: PackageIntel;
  /** false when a tarball could not be fetched; API evidence is then missing. */
  fetched: boolean;
  notes: string[];
}

const readPkg = (dir: string): Record<string, unknown> => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));

export async function buildIntel(change: PackageChange, deps: IntelDeps): Promise<IntelResult> {
  const empty: PackageIntel = { change, api: [], manifest: [], tokens: [], typesAvailable: true };
  const { from, to } = change;
  const comparable = !!to && semver.valid(to) && (!from || semver.valid(from));
  if (!comparable || change.bump === "removed" || change.bump === "replaced") return { intel: empty, fetched: true, notes: [] };

  const cacheFile = deps.cacheDir
    ? path.join(deps.cacheDir, "intel", createHash("sha1").update([INTEL_VERSION, change.name, from, to, deps.detector ? "d" : "", (deps.tokenFiles?.(change.name) ?? []).join(","), JSON.stringify(deps.typesFor?.(change.name) ?? null), (deps.usedEntries?.(change.name) ?? []).join(",")].join("|")).digest("hex") + ".json")
    : undefined;
  if (cacheFile && existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, "utf8")) as IntelResult;
      return { ...cached, intel: { ...cached.intel, change } };
    } catch { /* corrupt cache: recompute */ }
  }

  const [fromDir, toDir] = await Promise.all([from ? deps.source.fetch(change.name, from) : Promise.resolve(undefined), deps.source.fetch(change.name, to!)]);
  if (!toDir || (from && !fromDir)) {
    return { intel: { ...empty, typesAvailable: true }, fetched: false, notes: [`Tarball for ${change.name} unavailable; no API/manifest evidence.`] };
  }

  const notes: string[] = [];
  const toPkg = readPkg(toDir);
  const used = deps.usedEntries?.(change.name) ?? [];
  let toRes = resolveEntries(toDir, toPkg, used);
  let toTypes: TypesSide | undefined;
  if (!toRes.entries.length && !change.name.startsWith("@types/")) {
    toTypes = await atTypesEntries(change, to!, deps.typesFor?.(change.name)?.to, deps);
    if (toTypes) toRes = { ...toRes, entries: toTypes.entries };
  }
  const optsFor = async (pkg: Record<string, unknown>) => ({ detector: deps.detector, projectRoot: deps.projectRoot, deps: await resolveDeps(pkg, deps.source) });
  const intel: PackageIntel = { ...empty, typesAvailable: toRes.entries.length > 0, code: (() => { const c = codeSize(toDir, toPkg); return { to: c.bytes, format: c.format, treeShakable: c.treeShakable }; })() };
  if (toRes.skippedPatterns.length) notes.push(`${change.name}: ${toRes.skippedPatterns.length} wildcard export pattern(s) not diffed.`);

  if (fromDir) {
    const fromPkg = readPkg(fromDir);
    if (intel.code) intel.code.from = codeSize(fromDir, fromPkg).bytes;
    intel.manifest = diffManifest(fromPkg, toPkg);
    if (intel.typesAvailable) {
      let fromRes = resolveEntries(fromDir, fromPkg, used);
      let fromTypes: TypesSide | undefined;
      if (!fromRes.entries.length) {
        fromTypes = await atTypesEntries(change, from!, deps.typesFor?.(change.name)?.from, deps);
        if (fromTypes) fromRes = { ...fromRes, entries: fromTypes.entries };
      }
      if (toTypes || fromTypes) {
        const t = toTypes ?? fromTypes!;
        intel.typesFrom = { name: t.name, ...(fromTypes ? { from: fromTypes.version } : {}), to: (toTypes ?? t).version };
        notes.push(`${change.name} ships no types of its own: API diffed from ${t.name}${fromTypes && toTypes ? ` (${fromTypes.version} → ${toTypes.version})` : ""}. Type packages can lag the library, so absence of a change is weaker evidence.`);
      }
      intel.api = diffApi(change.name, describeApi(fromRes.entries, await optsFor(fromPkg)), describeApi(toRes.entries, await optsFor(toPkg)));
    }
    const tokenFiles = deps.tokenFiles?.(change.name) ?? [];
    if (tokenFiles.length) {
      const after = readTokens(toDir, tokenFiles);
      intel.tokens = diffTokens(readTokens(fromDir, tokenFiles), after);
      if (!after.size) notes.push(`${change.name}: none of the configured token files (${tokenFiles.join(", ")}) exist or contain tokens in ${to}.`);
    }
    const cl = extractChangelog(toDir, from!, to!);
    if (cl) intel.changelog = cl;
  }

  const result: IntelResult = { intel, fetched: true, notes };
  if (cacheFile) {
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify(result), "utf8");
  }
  return result;
}

/** Fetch intel for many packages with bounded concurrency (p-limit 8 per spec). */
export function buildAllIntel(changes: PackageChange[], deps: IntelDeps, limit = 8): Promise<IntelResult[]> {
  return mapLimit(changes, limit, (c) => buildIntel(c, deps));
}
