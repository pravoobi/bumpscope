import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, exitCodeFor, parseConfig, renderMarkdown, renderTerminal } from "@bumpscope/core";
import { reactAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};

// A fake "bundler": emits incompressible chunks whose sizes come from sizes.json, plus an esbuild-style metafile.
const BUILD = `
const fs = require("fs"), crypto = require("crypto");
const sizes = JSON.parse(fs.readFileSync("sizes.json", "utf8"));
fs.mkdirSync("dist", { recursive: true });
const emit = (f, kb) => fs.writeFileSync("dist/" + f, crypto.randomBytes(kb * 1024));
emit("main.js", sizes.main); emit("chunk-reports.js", sizes.reports);
const dup = sizes.dup ? { "node_modules/a/node_modules/dayjs/index.js": { bytesInOutput: 1 } } : {};
fs.writeFileSync("meta.json", JSON.stringify({ inputs: {}, outputs: {
  "dist/main.js": { bytes: sizes.main * 1024, entryPoint: "src/main.tsx", imports: [{ path: "dist/chunk-reports.js", kind: "dynamic-import" }], inputs: { "src/main.tsx": { bytesInOutput: 1 }, "node_modules/dayjs/index.js": { bytesInOutput: 1 } } },
  "dist/chunk-reports.js": { bytes: sizes.reports * 1024, imports: [], inputs: { "src/Reports.tsx": { bytesInOutput: 1 }, ...dup } },
} }));
`;

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-perf-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { jsx: "preserve", moduleResolution: "bundler", module: "esnext" } });
  w("src/main.tsx", `export const x = 1;\n`);
  w("src/Reports.tsx", `export const Reports = () => null;\n`);
  w("build.cjs", BUILD);
  w(".gitignore", "dist\nmeta.json\n.bumpscope\n");
  w("package.json", { name: "app", dependencies: {} });
  w("package-lock.json", { lockfileVersion: 3, packages: { "": {} } });
  w("sizes.json", { main: 40, reports: 20, dup: false });
  git("add", "-A"); git("commit", "-qm", "base");
  w("sizes.json", { main: 41, reports: 50, dup: true });
  git("add", "-A"); git("commit", "-qm", "head");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ctxFor = (perf: object = {}) => ({
  cwd: dir,
  config: parseConfig({ framework: "react", routes: [{ kind: "manual", map: { "/reports": "src/Reports.tsx" } }], perf: { buildCommand: "node build.cjs", installCommand: "", ...perf } }),
  git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], cacheDir: path.join(dir, ".cache-test"),
});

describe("--perf end to end", () => {
  it("builds base in a worktree and head in place, then reports route deltas and budgets", async () => {
    const { report, exitCode } = await analyze(ctxFor(), { base: "HEAD~1", head: "WORKTREE", perf: true });
    // head is the working tree: HEAD's committed state (dir is clean), so base→worktree equals the head commit's sizes
    expect(report.perf).toMatchObject({ basis: "gzip", newDuplicates: ["dayjs"] });
    expect(report.perf!.totalDeltaKb).toBeGreaterThan(28);
    expect(report.perf!.budgetsExceeded).toEqual(expect.arrayContaining(["total", "route:/reports", "duplicate:dayjs"]));
    const route = report.routes.find((r) => r.route.path === "/reports")!;
    expect(route.perf).toMatchObject({ overBudget: true });
    expect(route.perf!.deltaKb).toBeGreaterThan(28);
    expect(report.findings.filter((f) => f.rule === "perf-budget-exceeded").map((f) => f.severity)).toEqual(["high", "high", "high"]);
    expect(report.complete).toBe(true);
    expect(exitCode).toBe(0); // failOnBudget is off, and failOn is none

    const md = renderMarkdown(report);
    expect(md).toContain("### Performance");
    expect(md).toContain("`/reports`");
    expect(renderTerminal(report)).toMatch(/Bundle: [\d.]+ → [\d.]+ KB gzip/);

    // the worktree is gone and the user's tree was not left dirty by us
    expect(existsSync(path.join(dir, ".bumpscope", "wt-base"))).toBe(false);
    expect(git("worktree", "list").toString().trim().split("\n")).toHaveLength(1);
  }, 60_000);

  it("failOnBudget turns an exceeded budget into exit code 1", async () => {
    const { report, exitCode } = await analyze(ctxFor({ failOnBudget: true }), { base: "HEAD~1", head: "HEAD", perf: true });
    expect(report.perf!.budgetsExceeded.length).toBeGreaterThan(0);
    expect(exitCode).toBe(1);
    expect(exitCodeFor(report, "none", false)).toBe(0);
  }, 60_000);

  it("--base-stats / --head-stats skip the builds", async () => {
    const ctx = ctxFor({ buildCommand: undefined });
    const { report } = await analyze(ctx, { base: "HEAD~1", head: "HEAD", perf: true, baseStats: "meta.json", headStats: "meta.json" });
    expect(report.perf?.totalDeltaKb).toBe(0); // same file on both sides
  });

  it("a failing build degrades to incomplete with the reason; no build command is a config error", async () => {
    const { report, exitCode } = await analyze(ctxFor({ buildCommand: "node -e \"process.exit(3)\"" }), { base: "HEAD~1", head: "HEAD", perf: true });
    expect(report.perf).toBeUndefined();
    expect(report.complete).toBe(false);
    expect(exitCode).toBe(2);
    expect(report.coverage.notes.some((n) => n.includes("build failed (exit 3)"))).toBe(true);
    await expect(analyze(ctxFor({ buildCommand: undefined }), { base: "HEAD~1", head: "HEAD", perf: true })).rejects.toThrow(/perf\.buildCommand/);
  }, 60_000);

  it("without --perf nothing is built", async () => {
    const { report } = await analyze(ctxFor(), { base: "HEAD~1", head: "HEAD" });
    expect(report.perf).toBeUndefined();
  });
});
