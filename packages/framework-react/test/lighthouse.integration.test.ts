import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, renderMarkdown, renderTerminal, shellRunner, type CommandRunner, type ServerHandle } from "@bumpscope/core";
import { reactAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};
const BUILD = `const fs = require("fs"); fs.mkdirSync("dist", { recursive: true }); fs.writeFileSync("dist/main.js", "x".repeat(2000));
fs.writeFileSync("meta.json", JSON.stringify({ inputs: {}, outputs: { "dist/main.js": { bytes: 2000, entryPoint: "src/main.tsx", imports: [], inputs: {} } } }));`;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-lh-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { jsx: "preserve", moduleResolution: "bundler", module: "esnext" } });
  w("src/Reports.tsx", `export const Reports = () => null;\n`);
  w("src/User.tsx", `export const User = () => null;\n`);
  w("build.cjs", BUILD);
  w(".gitignore", "dist\n.bumpscope\n");
  w("package.json", { name: "app", dependencies: {} });
  w("package-lock.json", { lockfileVersion: 3, packages: { "": {} } });
  w("marker.txt", "base");
  git("add", "-A"); git("commit", "-qm", "base");
  w("marker.txt", "head");
  git("add", "-A"); git("commit", "-qm", "head");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Fake { started: string[]; stopped: number; urls: string[]; run: CommandRunner; start: (cmd: string, cwd: string) => ServerHandle; ready: () => Promise<boolean> }
/** Fake Lighthouse: LCP is 1000 ms on base and 1800 ms on head (with jitter); builds run for real. */
const fake = (opts: { crash?: boolean } = {}): Fake => {
  const f: Fake = {
    started: [], stopped: 0, urls: [],
    start(_cmd, cwd) {
      f.started.push(path.basename(cwd) === "wt-base" ? "base" : "head");
      return { exited: () => (opts.crash ? 1 : undefined), output: () => "boom: port in use", stop: async () => { f.stopped++; } };
    },
    ready: async () => true,
    async run(cmd, cwd, env) {
      if (!cmd.includes("lighthouse")) return shellRunner(cmd, cwd, env);
      const out = /--output-path="([^"]+)"/.exec(cmd)![1]!;
      f.urls.push(/"(http[^"]+)"/.exec(cmd)![1]!);
      const isBase = path.basename(cwd) === "wt-base";
      const jitter = [0, 100, -100][f.urls.length % 3]!;
      const audit = (numericValue: number) => ({ numericValue });
      writeFileSync(out, JSON.stringify({ audits: { "largest-contentful-paint": audit((isBase ? 1000 : 1800) + jitter), "total-blocking-time": audit(isBase ? 100 : 120), "cumulative-layout-shift": audit(isBase ? 0.01 : 0.02) } }));
      return { code: 0, output: "" };
    },
  };
  return f;
};

const ctxFor = (f: Fake, lighthouse: object = {}) => ({
  cwd: dir,
  config: parseConfig({
    framework: "react",
    routes: [{ kind: "manual", map: { "/reports": "src/Reports.tsx", "/users/:id": "src/User.tsx" } }],
    perf: { buildCommand: "node build.cjs", installCommand: "", lighthouse: { enabled: true, startCommand: "serve", baseUrl: "http://localhost:4173", ...lighthouse } },
  }),
  git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], cacheDir: path.join(dir, ".cache-test"),
  run: f.run, lighthouse: { start: f.start, ready: f.ready, pollMs: 0 },
});

describe("--perf with Lighthouse", () => {
  it("serves each built side, takes the median of 3 runs and flags a regression on the route", async () => {
    const f = fake();
    const { report } = await analyze(ctxFor(f), { base: "HEAD~1", head: "HEAD", perf: true });
    expect(f.started).toEqual(["base", "head"]); // each side served from its own build, one after the other
    expect(f.stopped).toBe(2);
    expect(f.urls).toHaveLength(6); // 1 loadable route × 3 runs × 2 sides
    expect(new Set(f.urls)).toEqual(new Set(["http://localhost:4173/reports"]));

    expect(report.lighthouse).toEqual([expect.objectContaining({ route: "/reports", runs: 3, overBudget: ["lcp"], lcpMs: { before: 1000, after: 1800 }, tbtMs: { before: 100, after: 120 } })]);
    const finding = report.findings.find((x) => x.rule === "perf-lighthouse-regression")!;
    expect(finding).toMatchObject({ severity: "medium", affectedRoutes: [expect.objectContaining({ path: "/reports" })] });
    expect(finding.evidence[0]!.text).toMatch(/LCP 1000 ms → 1800 ms \(base 900–1100, head 1700–1900\)/);
    expect(report.coverage.notes.join("\n")).toMatch(/skipped route\(s\) with parameters or wildcards: \/users\/:id/);
    expect(report.complete).toBe(true);
    expect(renderTerminal(report)).toMatch(/Lighthouse \(median of 3 run\(s\)/);
    expect(renderMarkdown(report)).toMatch(/\*\*Lighthouse\*\*[\s\S]*`\/reports`[\s\S]*⚠ lcp/);
  }, 90_000);

  it("a dynamic route can be mapped to a concrete URL", async () => {
    const f = fake();
    const { report } = await analyze(ctxFor(f, { paths: { "/users/:id": "/users/1" }, runs: 1, topRoutes: 5 }), { base: "HEAD~1", head: "HEAD", perf: true });
    expect(new Set(f.urls)).toEqual(new Set(["http://localhost:4173/reports", "http://localhost:4173/users/1"]));
    expect(report.lighthouse!.map((r) => r.route).sort()).toEqual(["/reports", "/users/:id"]);
  }, 90_000);

  it("a server that fails to start makes the run incomplete with the reason, and nothing is left running", async () => {
    const f = fake({ crash: true });
    const { report } = await analyze(ctxFor(f), { base: "HEAD~1", head: "HEAD", perf: true });
    expect(report.lighthouse).toBeUndefined();
    expect(report.complete).toBe(false);
    expect(report.coverage.notes.join("\n")).toMatch(/Lighthouse base: the server exited \(code 1\): boom: port in use/);
    expect(f.stopped).toBe(f.started.length);
  }, 90_000);
});
