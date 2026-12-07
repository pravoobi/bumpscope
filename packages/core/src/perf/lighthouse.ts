import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config } from "../config/schema";
import type { Evidence, Finding, LighthouseRow, RouteRef } from "../types";
import { stableId, type Logger } from "../util";
import type { CommandRunner } from "./build";

export interface LhMetrics { lcpMs: number; tbtMs: number; cls: number }
export interface LhRoute { path: string; url: string; runs: LhMetrics[] }
export interface LhSide { routes: LhRoute[] }

export interface ServerHandle {
  stop(): Promise<void>;
  /** Exit code once the process ended, else undefined. */
  exited(): number | undefined;
  output(): string;
}
/** Starts a long-running command (the app's preview server). Injectable so tests spawn nothing. */
export type ServerStarter = (command: string, cwd: string, env?: NodeJS.ProcessEnv) => ServerHandle;
/** Resolves true once the URL answers (any HTTP status). */
export type ReadyCheck = (url: string, signal: AbortSignal) => Promise<boolean>;

export interface LighthouseDeps {
  start?: ServerStarter;
  ready?: ReadyCheck;
  /** Pause between readiness polls (ms); tests set 0. */
  pollMs?: number;
}

export const startServer: ServerStarter = (command, cwd, env) => {
  const child = spawn(command, { cwd, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, CI: "1", BROWSER: "none" } });
  let out = "";
  let code: number | undefined;
  const keep = (d: Buffer) => { out = (out + d.toString()).slice(-4000); };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  child.on("close", (c) => { code = c ?? 1; });
  child.on("error", (e) => { out += String(e); code = 127; });
  return {
    exited: () => code,
    output: () => out,
    stop: () =>
      new Promise<void>((resolve) => {
        if (code !== undefined || !child.pid) return resolve();
        if (process.platform === "win32") {
          const k = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          k.on("close", () => resolve());
          k.on("error", () => resolve());
        } else {
          try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
          setTimeout(resolve, 300);
        }
      }),
  };
};

export const httpReady: ReadyCheck = async (url, signal) => {
  try { await fetch(url, { signal }); return true; } catch { return false; }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait for the server to answer; false when it exits first or the timeout passes. */
async function waitReady(url: string, handle: ServerHandle, timeoutMs: number, deps: LighthouseDeps): Promise<boolean> {
  const ready = deps.ready ?? httpReady;
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (handle.exited() !== undefined) return false;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 2000);
    try { if (await ready(url, ctl.signal)) return true; } finally { clearTimeout(timer); }
    await sleep(deps.pollMs ?? 500);
  }
  return false;
}

/** Route paths that can be opened as-is: no params or wildcards, not micro-frontend exposes. A `paths` override maps a dynamic route to a concrete URL path. */
export function loadablePaths(routePaths: string[], overrides: Record<string, string>, limit: number): { paths: { route: string; url: string }[]; skipped: string[] } {
  const paths: { route: string; url: string }[] = [];
  const skipped: string[] = [];
  for (const r of routePaths) {
    const url = overrides[r] ?? r;
    if (/[:*]|^mf:/.test(url) || !url.startsWith("/")) { skipped.push(r); continue; }
    if (paths.some((p) => p.url === url)) continue;
    if (paths.length < limit) paths.push({ route: r, url });
  }
  return { paths, skipped };
}

export function parseLighthouse(json: unknown): LhMetrics | undefined {
  const audits = (json as { audits?: Record<string, { numericValue?: number }> } | undefined)?.audits;
  if (!audits) return undefined;
  const lcp = audits["largest-contentful-paint"]?.numericValue;
  const tbt = audits["total-blocking-time"]?.numericValue;
  const cls = audits["cumulative-layout-shift"]?.numericValue;
  if (typeof lcp !== "number" || typeof tbt !== "number" || typeof cls !== "number") return undefined;
  return { lcpMs: lcp, tbtMs: tbt, cls };
}

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export interface MeasureLighthouseInput {
  root: string;
  label: "base" | "head";
  config: Config;
  paths: { route: string; url: string }[];
  run: CommandRunner;
  log: Logger;
  deps?: LighthouseDeps;
}

/** Serve the built tree at `root`, run Lighthouse `runs` times per route, stop the server. */
export async function measureLighthouse(input: MeasureLighthouseInput): Promise<{ side?: LhSide; notes: string[] }> {
  const { root, label, config, paths, run, log } = input;
  const lh = config.perf.lighthouse;
  const notes: string[] = [];
  const base = (lh.baseUrl ?? "http://localhost:4173").replace(/\/+$/, "");
  if (!lh.startCommand) return { notes: [`Lighthouse ${label}: perf.lighthouse.startCommand is not set.`] };
  const handle = (input.deps?.start ?? startServer)(lh.startCommand, root, lh.chromePath ? { CHROME_PATH: lh.chromePath } : undefined);
  try {
    log.info(`lighthouse: ${lh.startCommand} (${label})`);
    if (!(await waitReady(base + "/", handle, lh.readyTimeoutSec * 1000, input.deps ?? {}))) {
      const why = handle.exited() !== undefined ? `the server exited (code ${handle.exited()}): ${handle.output().trim().split(/\r?\n/).slice(-3).join(" | ")}` : `${base} did not answer within ${lh.readyTimeoutSec}s`;
      return { notes: [`Lighthouse ${label}: ${why}.`] };
    }
    const routes: LhRoute[] = [];
    for (const p of paths) {
      const runs: LhMetrics[] = [];
      for (let i = 0; i < lh.runs; i++) {
        const file = path.join(os.tmpdir(), `bumpscope-lh-${process.pid}-${label}-${Date.now()}-${i}.json`);
        const cmd = `${lh.command} "${base}${p.url}" --output=json --output-path="${file}" --only-categories=performance --quiet --chrome-flags="${lh.chromeFlags}"`;
        log.info(`lighthouse: ${label} ${p.url} (${i + 1}/${lh.runs})`);
        const res = await run(cmd, root, lh.chromePath ? { CHROME_PATH: lh.chromePath } : undefined);
        try {
          if (res.code !== 0 || !existsSync(file)) { notes.push(`Lighthouse ${label} ${p.url}: run ${i + 1} failed (exit ${res.code}): ${res.output.trim().split(/\r?\n/).slice(-2).join(" | ").slice(0, 300)}`); continue; }
          const m = parseLighthouse(JSON.parse(readFileSync(file, "utf8")));
          if (m) runs.push(m); else notes.push(`Lighthouse ${label} ${p.url}: run ${i + 1} had no LCP/TBT/CLS (page did not render?).`);
        } finally {
          rmSync(file, { force: true });
        }
      }
      if (runs.length) routes.push({ path: p.route, url: p.url, runs });
    }
    return routes.length ? { side: { routes }, notes } : { notes: [...notes, `Lighthouse ${label}: no run produced metrics.`] };
  } finally {
    await handle.stop();
    await sleep(500); // let the port free up before the other side starts
  }
}

const round = (n: number, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
const spread = (xs: number[]) => (xs.length > 1 ? `${round(Math.min(...xs))}–${round(Math.max(...xs))}` : `${round(xs[0] ?? 0)}`);

/** Median metrics per route, base vs head; routes with an exceeded budget become findings (medium: lab metrics are noisy). */
export function compareLighthouse(base: LhSide, head: LhSide, routes: RouteRef[], config: Pick<Config, "perf">): { rows: LighthouseRow[]; findings: Finding[]; notes: string[] } {
  const b = config.perf.lighthouse.budgets;
  const rows: LighthouseRow[] = [];
  const findings: Finding[] = [];
  const notes: string[] = [];
  const baseBy = new Map(base.routes.map((r) => [r.path, r]));
  for (const h of head.routes) {
    const o = baseBy.get(h.path);
    if (!o) { notes.push(`Lighthouse: ${h.path} was measured at head only.`); continue; }
    const med = (rs: LhRoute, k: keyof LhMetrics) => median(rs.runs.map((r) => r[k]));
    const lcp = { before: round(med(o, "lcpMs")), after: round(med(h, "lcpMs")) };
    const tbt = { before: round(med(o, "tbtMs")), after: round(med(h, "tbtMs")) };
    const cls = { before: round(med(o, "cls"), 3), after: round(med(h, "cls"), 3) };
    const over: string[] = [];
    if (lcp.after - lcp.before > b.lcpMs) over.push("lcp");
    if (tbt.after - tbt.before > b.tbtMs) over.push("tbt");
    if (round(cls.after - cls.before, 3) > b.cls) over.push("cls");
    rows.push({ route: h.path, url: h.url, runs: Math.min(o.runs.length, h.runs.length), lcpMs: lcp, tbtMs: tbt, cls, overBudget: over });
    if (!over.length) continue;
    const ref = routes.find((r) => r.path === h.path);
    const fmt = (name: string, v: { before: number; after: number }, unit: string, k: keyof LhMetrics, d = 0) => `${name} ${v.before}${unit} → ${v.after}${unit} (base ${spread(o.runs.map((r) => r[k]))}, head ${spread(h.runs.map((r) => r[k]))})`;
    const evidence: Evidence[] = [{ type: "perf", ref: `lighthouse:${h.path}`, text: `median of ${rows.at(-1)!.runs} run(s): ${[fmt("LCP", lcp, " ms", "lcpMs"), fmt("TBT", tbt, " ms", "tbtMs"), fmt("CLS", cls, "", "cls", 3)].join("; ")}` }];
    findings.push({
      id: stableId("(lighthouse)", h.path, "", "perf-lighthouse-regression"), package: "(lighthouse)", rule: "perf-lighthouse-regression", severity: "medium", confidence: "medium",
      title: `Lighthouse: ${h.path} regressed (${over.map((m) => m.toUpperCase()).join(", ")} over budget)`,
      affectedRoutes: ref ? [ref] : [], affectedComponents: [], global: !ref, evidence,
    });
  }
  for (const r of base.routes) if (!head.routes.some((h) => h.path === r.path)) notes.push(`Lighthouse: ${r.path} was measured at base only.`);
  return { rows, findings, notes };
}
