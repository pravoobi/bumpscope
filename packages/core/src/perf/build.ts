import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Config } from "../config/schema";
import { WORKTREE, type GitService } from "../git";
import type { PackageManager } from "../types";
import { ConfigError, type Logger } from "../util";
import { parseStats, STATS_CANDIDATES, type BuildStats } from "./stats";

export interface CommandResult { code: number; output: string }
/** Runs a shell command; injectable so tests do not spawn processes. */
export type CommandRunner = (command: string, cwd: string, env?: NodeJS.ProcessEnv) => Promise<CommandResult>;

export const shellRunner: CommandRunner = (command, cwd, env) =>
  new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, windowsHide: true, env: { ...process.env, ...env, CI: "1" } });
    let output = "";
    const keep = (d: Buffer) => { output = (output + d.toString()).slice(-20_000); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill(), 30 * 60_000);
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, output: String(e) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, output }); });
  });

/** Frozen, script-free install for the base worktree (never runs lifecycle scripts unless `perf.allowScripts`). */
export function installCommand(pm: PackageManager, allowScripts: boolean): string {
  const ignore = allowScripts ? "" : " --ignore-scripts";
  switch (pm) {
    case "pnpm": return `pnpm install --frozen-lockfile${ignore}`;
    case "yarn": return `yarn install --frozen-lockfile${ignore}`;
    case "yarn-berry": return allowScripts ? "yarn install --immutable" : "yarn install --immutable --mode=skip-build";
    default: return `npm ci${ignore}`;
  }
}

export interface SideSpec {
  label: "base" | "head";
  /** Resolved ref (`WORKTREE` = the current tree). */
  ref: string;
  /** Precomputed stats file (relative to cwd or absolute); skips the build. */
  statsFile?: string;
  /** Runs after a successful build while the built tree still exists (e.g. Lighthouse against a preview server). */
  afterBuild?: (root: string) => Promise<void>;
}

export interface SideResult {
  stats?: BuildStats;
  notes: string[];
  /** false when this side could not be measured. */
  ok: boolean;
}

export interface BuildDeps {
  cwd: string;
  config: Config;
  git: GitService;
  log: Logger;
  packageManager: PackageManager;
  run?: CommandRunner;
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

function locateStats(root: string, config: Config): string | undefined {
  const explicit = config.perf.statsFile;
  if (explicit) { const p = path.resolve(root, explicit); return existsSync(p) ? p : undefined; }
  for (const c of [...STATS_CANDIDATES, ...angularStatsCandidates(root)]) {
    const p = path.join(root, c);
    if (!existsSync(p)) continue;
    try { if (parseStats(readJson(p), { searchDirs: [], treeRoot: root })) return p; } catch { /* not a stats file */ }
  }
  return undefined;
}

/** Angular CLI (`ng build --stats-json`) writes `dist/<project>/stats.json`, with the files in `dist/<project>/browser`. */
function angularStatsCandidates(root: string): string[] {
  const out: string[] = [];
  try {
    for (const d of readdirSync(path.join(root, "dist"), { withFileTypes: true })) {
      if (d.isDirectory()) out.push(`dist/${d.name}/stats.json`, `dist/${d.name}/browser/stats.json`);
    }
  } catch { /* no dist directory */ }
  return out;
}

function parseAt(file: string, root: string, config: Config): BuildStats | undefined {
  const dir = path.dirname(file);
  const outDir = config.perf.outDir ? path.resolve(root, config.perf.outDir) : undefined;
  const searchDirs = [...new Set([outDir, dir, path.join(dir, "browser"), path.dirname(dir), root, path.join(root, "dist"), path.join(root, "build")].filter((d): d is string => !!d))];
  return parseStats(readJson(file), { searchDirs, treeRoot: root });
}

/** Measure one side: use a precomputed stats file, or build it (base in a worktree, head in the current tree). */
export async function measureSide(side: SideSpec, deps: BuildDeps): Promise<SideResult> {
  const { cwd, config, git, log } = deps;
  const run = deps.run ?? shellRunner;
  const notes: string[] = [];

  if (side.statsFile) {
    const file = path.resolve(cwd, side.statsFile);
    if (!existsSync(file)) return { ok: false, notes: [`Perf ${side.label}: stats file ${side.statsFile} not found.`] };
    try {
      const stats = parseAt(file, cwd, config);
      if (!stats) return { ok: false, notes: [`Perf ${side.label}: ${side.statsFile} is not a webpack stats, Vite manifest or esbuild metafile.`] };
      return finish(side, stats, notes);
    } catch (e) {
      return { ok: false, notes: [`Perf ${side.label}: could not read ${side.statsFile} (${(e as Error).message}).`] };
    }
  }

  const buildCommand = config.perf.buildCommand;
  if (!buildCommand) throw new ConfigError("--perf needs `perf.buildCommand` in the config (or --base-stats/--head-stats files).");

  let root = cwd;
  let worktree: string | undefined;
  try {
    if (side.ref !== WORKTREE) {
      worktree = path.join(cwd, ".bumpscope", `wt-${side.label}`);
      log.info(`perf: checking out ${side.label} (${side.ref.slice(0, 10)}) into ${path.relative(cwd, worktree)}`);
      root = await git.worktreeAdd(worktree, side.ref);
      const install = config.perf.installCommand ?? installCommand(deps.packageManager, config.perf.allowScripts);
      if (install) {
        log.info(`perf: ${install}`);
        const r = await run(install, root);
        if (r.code !== 0) return { ok: false, notes: [`Perf ${side.label}: install failed (exit ${r.code}): ${tail(r.output)}`] };
      }
    }
    log.info(`perf: building ${side.label}: ${buildCommand}`);
    const built = await run(buildCommand, root);
    if (built.code !== 0) return { ok: false, notes: [`Perf ${side.label}: build failed (exit ${built.code}): ${tail(built.output)}`] };
    if (side.afterBuild) await side.afterBuild(root).catch((e) => log.warn(`perf: ${side.label} post-build step failed: ${(e as Error).message}`));
    const file = locateStats(root, config);
    if (!file) {
      return { ok: false, notes: [`Perf ${side.label}: no stats file found after the build. Emit one (webpack --json > stats.json, vite build.manifest, esbuild metafile) or set perf.statsFile.`] };
    }
    const stats = parseAt(file, root, config);
    if (!stats) return { ok: false, notes: [`Perf ${side.label}: ${path.relative(root, file)} is not a recognised stats format.`] };
    return finish(side, stats, notes);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return { ok: false, notes: [`Perf ${side.label}: ${(e as Error).message}`] };
  } finally {
    if (worktree) await git.worktreeRemove(worktree).catch(() => undefined);
  }
}

function finish(side: SideSpec, stats: BuildStats, notes: string[]): SideResult {
  if (!stats.chunks.length || stats.chunks.every((c) => c.raw === 0)) {
    return { ok: false, notes: [`Perf ${side.label}: the stats contain no sized chunks (is the build output next to them?).`] };
  }
  return { ok: true, stats, notes: [...notes, ...stats.notes] };
}

const ANSI = /\x1b\[[0-9;]*m/g;
const ERRORISH = /error|failed|cannot|not exported|not found|unexpected|missing/i;

/** The lines of build output worth showing: error-looking lines first (stack traces bury them), then the last line. */
const tail = (s: string) => {
  const lines = s.replace(ANSI, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const errors = lines.filter((l) => ERRORISH.test(l) && !l.startsWith("at ")).slice(0, 4);
  const picked = errors.length ? [...errors, ...lines.slice(-1).filter((l) => !errors.includes(l))] : lines.slice(-6);
  return picked.join(" | ").slice(0, 600);
};

