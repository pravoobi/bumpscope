import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, type FetchLike, type PackageSource } from "@bumpscope/core";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: object) => writeFileSync(path.join(dir, f), JSON.stringify(c));
const state = (v: string) => { w("package.json", { name: "app", dependencies: { lodash: `^${v}` } }); w("package-lock.json", { lockfileVersion: 3, packages: { "": {}, "node_modules/lodash": { version: v, resolved: `https://npm.acme.dev/lodash/-/lodash-${v}.tgz` } } }); };
const calls: string[] = [];
const osv: FetchLike = async (url, init) => {
  calls.push(url);
  const q = (JSON.parse(init!.body!) as { queries: { version: string }[] }).queries;
  return { ok: true, status: 200, text: async () => "", json: async () => ({ results: q.map((x) => ({ vulns: x.version === "4.17.20" ? [{ id: "GHSA-35jh-r3h4-6jhm" }] : [] })) }) };
};

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-osv-"));
  git("init", "-q", "-b", "main");
  state("4.17.20"); git("add", "-A"); git("commit", "-qm", "base");
  state("4.17.21"); git("add", "-A"); git("commit", "-qm", "bump");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (net: object, offline = false, source?: PackageSource) => {
  calls.length = 0;
  return analyze({ cwd: dir, config: parseConfig({ network: net }), git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [], fetch: osv, offline, source }, { base: "HEAD~1", head: "HEAD" });
};

describe("OSV advisories in the pipeline", () => {
  it("is opt-in: nothing is sent by default", async () => {
    const { report } = await run({});
    expect(calls).toEqual([]);
    expect(report.changeSet.changes[0]!.advisoriesFixed).toEqual([]);
  });
  it("records fixed advisories and reports them as an info finding", async () => {
    const { report } = await run({ osv: true });
    expect(report.changeSet.changes[0]!.advisoriesFixed).toEqual(["GHSA-35jh-r3h4-6jhm"]);
    expect(report.findings.find((f) => f.rule === "advisory-fixed")).toMatchObject({ severity: "info", package: "lodash" });
  });
  it("never sends packages listed in network.privatePackages", async () => {
    const { report } = await run({ osv: true, privatePackages: ["lodash"] });
    expect(calls).toEqual([]);
    expect(report.coverage.notes.join("\n")).toMatch(/1 package\(s\) from private registries were not sent/);
  });
  it("never sends packages the source places on a private registry (from the lockfile's tarball URL), and says why a fetch failed", async () => {
    const seen: (string | undefined)[] = [];
    const source: PackageSource = {
      fetch: async (_n, _v, origin) => { seen.push(origin?.resolved); return undefined; },
      failure: (n, v) => `401 from npm.acme.dev (${n}@${v})`,
      isPrivate: (_n, origin) => !!origin?.resolved?.startsWith("https://npm.acme.dev/"),
    };
    const { report } = await run({ osv: true }, false, source);
    expect(calls).toEqual([]);
    expect(seen).toContain("https://npm.acme.dev/lodash/-/lodash-4.17.21.tgz");
    expect(report.coverage.notes).toContain("lodash: 401 from npm.acme.dev (lodash@4.17.21).");
    expect(report.complete).toBe(false);
  });
  it("--offline skips the lookup with a note", async () => {
    const { report } = await run({ osv: true }, true);
    expect(calls).toEqual([]);
    expect(report.coverage.notes.join("\n")).toMatch(/OSV.*offline/);
  });
});
