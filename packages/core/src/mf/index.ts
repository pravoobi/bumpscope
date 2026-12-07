import path from "node:path";
import semver from "semver";
import type { Config } from "../config/schema";
import type { GitService } from "../git";
import type { FetchLike } from "../storybook";
import type { Finding, PackageChange, RouteRef } from "../types";
import { stableId } from "../util";
import { checkFederation, type MfProblem, type PeerData } from "./check";
import { readFederationConfig, type FederationConfig, type SharedEntry } from "./config";

export { checkFederation, type MfProblem, type PeerData } from "./check";
export { readFederationConfig, type FederationConfig, type SharedEntry } from "./config";

const CONFIG_NAME = /^(?:webpack|rspack|rsbuild|vite|rollup|module-federation)[\w.-]*\.[cm]?[jt]s$/;
const EXTS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs"];

export interface MfResult {
  problems: MfProblem[];
  findings: Finding[];
  /** Exposed modules of a remote, as routes. */
  routes: RouteRef[];
  notes: string[];
  /** false when a peer could not be loaded: the check is partial. */
  complete: boolean;
}

export interface MfInput {
  git: GitService;
  config: Config;
  head: string;
  changes: PackageChange[];
  /** head lockfile: package → installed versions. */
  headVersions: Map<string, Set<string>>;
  /** all analyzable files at head (for resolving exposed modules). */
  files: Iterable<string>;
  fetch?: FetchLike;
  offline?: boolean;
}

const highest = (vs: Set<string> | undefined) => [...(vs ?? [])].filter((v) => semver.valid(v)).sort(semver.rcompare)[0];

async function loadPeer(p: { name: string; versions?: string; manifest?: string }, input: MfInput, notes: string[]): Promise<PeerData | undefined> {
  if (p.versions) {
    const text = await input.git.show(input.head, p.versions.replace(/^\.\//, ""));
    if (text === undefined) { notes.push(`MF peer ${p.name}: versions file ${p.versions} not found.`); return undefined; }
    try {
      const json = JSON.parse(text) as Record<string, string>;
      return { name: p.name, versions: new Map(Object.entries(json).filter(([, v]) => typeof v === "string")) };
    } catch { notes.push(`MF peer ${p.name}: ${p.versions} is not valid JSON.`); return undefined; }
  }
  if (p.manifest) {
    if (input.offline || !input.fetch) { notes.push(`MF peer ${p.name}: manifest ${p.manifest} not fetched (offline).`); return undefined; }
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10_000);
      const res = await input.fetch(p.manifest, { signal: ctl.signal }).finally(() => clearTimeout(timer));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { shared?: { name: string; version?: string; requiredVersion?: string; singleton?: boolean }[] };
      const peer: PeerData = { name: p.name, versions: new Map(), required: new Map(), singleton: new Map() };
      for (const s of json.shared ?? []) {
        if (s.version) peer.versions.set(s.name, s.version);
        if (s.requiredVersion) peer.required!.set(s.name, s.requiredVersion);
        if (s.singleton) peer.singleton!.set(s.name, true);
      }
      return peer;
    } catch (e) { notes.push(`MF peer ${p.name}: could not load ${p.manifest} (${(e as Error).message}).`); return undefined; }
  }
  notes.push(`MF peer ${p.name}: neither \`versions\` nor \`manifest\` configured.`);
  return undefined;
}

function resolveExposed(configFile: string, target: string, files: Set<string>): string | undefined {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(configFile), target.replace(/\\/g, "/")));
  if (files.has(base)) return base;
  for (const e of EXTS) if (files.has(base + e)) return base + e;
  for (const e of EXTS) if (files.has(`${base}/index${e}`)) return `${base}/index${e}`;
  return undefined;
}

export async function evaluateFederation(input: MfInput): Promise<MfResult> {
  const mf = input.config.moduleFederation!;
  const notes: string[] = [];
  const result: MfResult = { problems: [], findings: [], routes: [], notes, complete: true };
  const fileSet = new Set(input.files);

  let configFiles = mf.configFiles;
  if (!configFiles.length) {
    configFiles = (await input.git.listFiles(input.head)).filter((f) => !f.includes("/") && CONFIG_NAME.test(f));
    if (!configFiles.length) notes.push("Module Federation: no bundler config found at the project root; set moduleFederation.configFiles.");
  }
  const texts = await input.git.readMany(input.head, configFiles);
  const parsed: FederationConfig[] = [];
  for (const f of configFiles) {
    const text = texts.get(f);
    if (text === undefined) { notes.push(`Module Federation: config file ${f} not found.`); continue; }
    const r = readFederationConfig(f, text);
    parsed.push(...r.configs);
    notes.push(...r.notes);
    if (!r.configs.length) notes.push(`Module Federation: no federation options found in ${f}.`);
  }

  // Inline overrides win; they are the escape hatch when the config cannot be read statically.
  const shared = new Map<string, SharedEntry>();
  for (const c of parsed) for (const s of c.shared) shared.set(s.name, s);
  for (const [name, s] of Object.entries(mf.shared ?? {})) shared.set(name, { ...shared.get(name), name, ...s });
  const exposes = Object.assign({}, ...parsed.map((c) => c.exposes), mf.exposes ?? {}) as Record<string, string>;
  const remoteName = mf.name ?? parsed.find((c) => c.name)?.name ?? "remote";
  const exposeBase = parsed.find((c) => Object.keys(c.exposes).length)?.file ?? configFiles[0] ?? "";

  // Exposed modules are the remote's routes.
  if (mf.role !== "host") {
    for (const [key, target] of Object.entries(exposes)) {
      const file = resolveExposed(exposeBase, target, fileSet);
      if (!file) { notes.push(`Module Federation: exposed module ${key} → ${target} not found.`); continue; }
      result.routes.push({ path: `mf:${remoteName}${key.replace(/^\./, "")}`, file, source: "mf-exposed" });
    }
  }

  const changed = new Set(input.changes.filter((c) => c.bump !== "removed").map((c) => c.name));
  const sharedChanged = [...shared.keys()].filter((n) => changed.has(n));
  if (!sharedChanged.length) { notes.push("Module Federation: no shared package changed; no compatibility check needed."); return result; }
  if (!mf.peers.length) { notes.push("Module Federation: shared packages changed but no peers are configured; compatibility with remotes/hosts is unknown."); return result; }

  const peers: PeerData[] = [];
  for (const p of mf.peers) {
    const data = await loadPeer(p, input, notes);
    if (data) peers.push(data); else result.complete = false;
  }
  const installed = new Map<string, string>();
  for (const n of sharedChanged) { const v = highest(input.headVersions.get(n)); if (v) installed.set(n, v); }
  const { problems, notes: checkNotes } = checkFederation({ shared: [...shared.values()], installed, changed, peers });
  notes.push(...checkNotes);
  result.problems = problems;

  const byName = new Map(input.changes.map((c) => [c.name, c]));
  for (const pr of problems) {
    const c = byName.get(pr.package);
    result.findings.push({
      id: stableId(pr.package, pr.peer, "", "mf-singleton-mismatch"),
      package: pr.package,
      rule: "mf-singleton-mismatch",
      severity: pr.severity,
      confidence: "high",
      title: `Module Federation: ${pr.package} vs ${pr.peer}: ${pr.problem.split("; ")[0]}`,
      affectedRoutes: [], affectedComponents: [], global: true,
      evidence: [
        { type: "mf-compat", ref: `mf:${pr.peer}:${pr.package}`, text: pr.problem },
        ...(c ? [{ type: "lockfile" as const, ref: `lockfile:${c.name}`, text: `${c.name} ${c.from ?? "∅"} → ${c.to ?? "∅"} (${c.bump})` }] : []),
      ],
    });
  }
  return result;
}
