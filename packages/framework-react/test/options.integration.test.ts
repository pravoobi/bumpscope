import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, type PackageSource } from "@bumpscope/core";
import { reactAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};
const fx = (v: string) => path.join(import.meta.dirname, "fixtures", `opts-${v}`);
const source: PackageSource = { fetch: async (n, v) => (n === "@fixture/opts" ? { "1.0.0": fx("1.0.0"), "2.0.0": fx("2.0.0") }[v] : undefined) };
const pkgJson = (v: string) => ({ name: "app", dependencies: { react: "^18.3.1", "@fixture/opts": v } });
const lock = (v: string) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/react": { version: "18.3.1" }, "node_modules/@fixture/opts": { version: v } } });

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-opt-int-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { jsx: "preserve", moduleResolution: "bundler", module: "esnext" } });
  w("src/routes.tsx", `import A from "./A";\nimport B from "./B";\nimport C from "./C";\nexport const routes = [{ path: "/a", element: <A /> }, { path: "/b", element: <B /> }, { path: "/c", element: <C /> }];\n`);
  // A passes a removed option explicitly (hook, nested constructor option).
  w("src/A.tsx", `import { Client, useThing } from "@fixture/opts";\nconst client = new Client({ defaults: { queries: { cacheTime: 5, retry: 1 } } });\nexport default () => { const t = useThing("k", { cacheTime: 1, mode: "x" }); return <i>{t.data}{String(client)}</i>; };\n`);
  // B forwards an options object it cannot see: possible, not certain.
  w("src/B.tsx", `import { build, useThing } from "@fixture/opts";\nexport default ({ opts }: { opts: any }) => { build(opts); return <i>{useThing(opts).data}</i>; };\n`);
  // C only passes options that still exist.
  w("src/C.tsx", `import { build, other, useThing } from "@fixture/opts";\nother({ a: 1 });\nbuild({ b: 2 });\nexport default () => <i>{useThing({ key: "k", mode: "a" } as any).data}</i>;\n`);
  w("package.json", pkgJson("^1.0.0")); w("package-lock.json", lock("1.0.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  w("package.json", pkgJson("^2.0.0")); w("package-lock.json", lock("2.0.0"));
  git("add", "-A"); git("commit", "-qm", "upgrade");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("options objects passed to calls and constructors", () => {
  it("flags removed options that are passed, and is honest about forwarded objects", async () => {
    const config = parseConfig({ framework: "react", routes: [{ kind: "react-router-object", files: ["src/routes.tsx"] }] });
    const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test") };
    const { report } = await analyze(ctx, { base: "HEAD~1", head: "HEAD" });
    const removed = report.findings.filter((f) => f.rule === "prop-removed-used");
    const paths = (f?: { affectedRoutes: { path: string }[] }) => f?.affectedRoutes.map((r) => r.path).sort();

    const hook = removed.find((f) => f.title.startsWith("useThing()"))!;
    expect(hook).toMatchObject({ severity: "critical", confidence: "high" });
    expect(hook.title).toContain("cacheTime");
    expect(hook.title).not.toContain("keepData"); // removed, but nobody passes it
    expect(paths(hook)).toEqual(["/a"]);

    const ctor = removed.find((f) => f.title.startsWith("Client()"))!;
    expect(ctor.title).toContain("defaults.queries.cacheTime");
    expect(paths(ctor)).toEqual(["/a"]);

    // B's `useThing(opts)` could pass anything: only a low-confidence "possible" hit, never critical.
    expect(removed.every((f) => f.affectedRoutes.every((r) => r.path !== "/b") || f.confidence === "low")).toBe(true);
    // `a` became required: C calls build({ b }) without it; B forwards an unknown object, so it is skipped rather than guessed.
    const req = report.findings.find((f) => f.rule === "prop-made-required-not-passed" && f.title.startsWith("build()"));
    expect(req?.title).toContain("a");
    expect(paths(req)).toEqual(["/c"]);
    // `other({ a: 1 })` is unchanged and C's useThing call passes only existing options.
    expect(report.findings.some((f) => f.title.includes("other"))).toBe(false);
    expect(report.findings.every((f) => f.evidence.length > 0)).toBe(true);
  });
});
