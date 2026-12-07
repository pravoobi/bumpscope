import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, renderMarkdown, type Annotator, type FetchLike, type PackageSource } from "@bumpscope/core";
import { reactAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};
const fx = (v: string) => path.join(import.meta.dirname, "fixtures", `ui-${v}`);
const source: PackageSource = { fetch: async (n, v) => (n === "@fixture/ui" ? { "1.0.0": fx("1.0.0"), "2.0.0": fx("2.0.0") }[v] : undefined) };
const SB = "https://ui.example.dev/storybook";
const fetched: string[] = [];
const fakeFetch: FetchLike = async (url) => {
  fetched.push(url);
  const body = { v: 5, entries: { "button--docs": { id: "button--docs", title: "Inputs/Button", type: "docs" }, "button--primary": { id: "button--primary", title: "Inputs/Button", type: "story" } } };
  return { ok: url.endsWith("/index.json"), status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};

const pkgJson = (ui: string) => ({ name: "app", dependencies: { react: "^18.3.1", "@fixture/ui": ui } });
const lock = (ui: string) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/react": { version: "18.3.1" }, "node_modules/@fixture/ui": { version: ui } } });

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-m3-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { jsx: "preserve", moduleResolution: "bundler", module: "esnext" } });
  w("app/layout.tsx", `import "./globals.css";\nexport default ({ children }: any) => <html><body>{children}</body></html>;\n`);
  w("app/globals.css", `body { color: var(--ui-color-primary); padding: var(--ui-gap); }\n`);
  w("app/page.tsx", `export default () => <h1>home</h1>;\n`);
  w("app/reports/page.tsx", `import { Button } from "@fixture/ui";\nexport default () => <Button legacy size="sm" />;\n`);
  w("src/Widget.tsx", `import { Card } from "@fixture/ui";\nexport const Widget = () => <Card />;\n`);
  w("webpack.config.js", `const { ModuleFederationPlugin } = require("webpack").container;
module.exports = { plugins: [new ModuleFederationPlugin({ name: "app", exposes: { "./Widget": "./src/Widget" }, shared: { "@fixture/ui": { singleton: true }, react: { singleton: true } } })] };\n`);
  w("mf/reports.json", { "@fixture/ui": "1.0.0", react: "18.3.1" });
  w("package.json", pkgJson("^1.0.0")); w("package-lock.json", lock("1.0.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  w("package.json", pkgJson("^2.0.0")); w("package-lock.json", lock("2.0.0"));
  git("add", "-A"); git("commit", "-qm", "upgrade");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("M3 end-to-end: next routes, tokens, storybook, module federation", () => {
  it("covers all four", async () => {
    const config = parseConfig({
      routes: [{ kind: "nextjs-app", dir: "app" }],
      componentLibraries: [{ package: "@fixture/ui", storybook: { url: SB, index: `${SB}/index.json` }, tokens: ["tokens.css"] }],
      moduleFederation: { role: "both", configFiles: ["webpack.config.js"], peers: [{ name: "reports", versions: "mf/reports.json" }] },
    });
    const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test"), fetch: fakeFetch };
    const { report } = await analyze(ctx, { base: "HEAD~1", head: "HEAD" });
    const rule = (r: string) => report.findings.filter((f) => f.rule === r);
    const paths = (f: { affectedRoutes: { path: string }[] }) => f.affectedRoutes.map((r) => r.path).sort();

    // Next.js app routes (layout wraps both pages) and the exposed MF module as a route.
    expect(report.routes.map((r) => r.route.path).sort()).toEqual(["/", "/reports", "mf:app/Widget"]);
    expect(report.routes.find((r) => r.route.path === "mf:app/Widget")?.route.source).toBe("mf-exposed");

    // Tokens: --ui-gap removed (high), --ui-color-primary changed (medium); the unused --ui-unused is silent. Reached via globals.css → layout.
    const tokens = rule("token-changed-used");
    expect(tokens.map((f) => [f.title.match(/--[\w-]+/)![0], f.severity]).sort()).toEqual([["--ui-color-primary", "medium"], ["--ui-gap", "high"]]);
    expect(paths(tokens[0]!)).toEqual(["/", "/reports"]);
    expect(tokens.every((f) => f.evidence.some((e) => e.type === "token"))).toBe(true);
    expect(tokens.every((f) => f.global)).toBe(true); // globals.css is imported by the root layout

    // Storybook: matched story for Button, root link for symbols with no story, nothing for tokens.
    const button = rule("prop-removed-used").find((f) => f.title.includes("Button"))!;
    expect(button.storybookLinks).toEqual([`${SB}/?path=/docs/button--docs`, `${SB}/?path=/story/button--primary`]);
    expect(rule("prop-made-required-not-passed")[0]?.storybookLinks).toEqual([`${SB}/`]);
    expect(tokens.every((f) => !f.storybookLinks)).toBe(true);
    expect(fetched).toEqual([`${SB}/index.json`]);

    // Module Federation: singleton @fixture/ui 2.0.0 here vs 1.0.0 in the peer. react did not change → not checked.
    expect(report.mf).toEqual([expect.objectContaining({ peer: "reports", package: "@fixture/ui", severity: "critical" })]);
    const mf = rule("mf-singleton-mismatch");
    expect(mf).toHaveLength(1);
    expect(mf[0]).toMatchObject({ severity: "critical", global: true });
    expect(mf[0]!.evidence[0]!.type).toBe("mf-compat");

    // The exposed Widget uses Card → the remote entry shows up as an affected "route".
    expect(report.findings.some((f) => f.affectedRoutes.some((r) => r.path === "mf:app/Widget"))).toBe(true);
    expect(report.complete).toBe(true);
  });

  it("offline: no Storybook fetch, root links only; unreadable peers degrade to incomplete", async () => {
    fetched.length = 0;
    const config = parseConfig({
      routes: [{ kind: "nextjs-app", dir: "app" }],
      componentLibraries: [{ package: "@fixture/ui", storybook: { url: SB, index: `${SB}/index.json` } }],
      moduleFederation: { role: "host", configFiles: ["webpack.config.js"], peers: [{ name: "billing", manifest: "https://cdn.example.dev/mf-manifest.json" }] },
    });
    const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test"), fetch: fakeFetch, offline: true };
    const { report } = await analyze(ctx, { base: "HEAD~1", head: "HEAD" });
    expect(fetched).toEqual([]);
    expect(report.findings.find((f) => f.rule === "prop-removed-used")?.storybookLinks).toEqual([`${SB}/`]);
    expect(report.complete).toBe(false);
    expect(report.coverage.notes.some((n) => n.includes("MF peer billing"))).toBe(true);
    expect(report.mf).toBeUndefined();
  });

  it("agent annotation attaches to the primary finding, never changes severities, and is off unless asked", async () => {
    const config = parseConfig({ routes: [{ kind: "nextjs-app", dir: "app" }] });
    let seen: string[] = [];
    const annotator: Annotator = {
      id: "stub",
      async annotate(bundles, o) {
        seen = bundles.map((b) => b.package);
        const b = bundles.find((x) => x.package === "@fixture/ui")!;
        expect(b.usages.some((u) => u.file === "app/reports/page.tsx")).toBe(true);
        expect(b.citable).toContain("app/reports/page.tsx:2");
        const out = new Map();
        out.set("@fixture/ui", { annotation: { agent: "stub", risk: "low", rationale: "looks fine", behaviouralConcerns: ["c"], manualChecks: [{ route: "/reports", steps: ["open it"] }], citations: [b.citable[0]!] } });
        expect(o.isCitable("@fixture/ui", "app/reports/page.tsx:2")).toBe(true);
        expect(o.isCitable("@fixture/ui", "app/reports/page.tsx:99")).toBe(false);
        return out;
      },
    };
    const base = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test"), annotator };
    const off = await analyze(base, { base: "HEAD~1", head: "HEAD" });
    expect(seen).toEqual([]);
    expect(off.report.findings.some((f) => f.agent)).toBe(false);

    const on = await analyze(base, { base: "HEAD~1", head: "HEAD", llm: true });
    const annotated = on.report.findings.filter((f) => f.agent);
    expect(annotated).toHaveLength(1);
    expect(annotated[0]!.package).toBe("@fixture/ui");
    expect(annotated[0]!.severity).toBe("critical"); // deterministic severity untouched by the agent's "low"
    expect(on.report.findings.map((f) => [f.id, f.severity])).toEqual(off.report.findings.map((f) => [f.id, f.severity]));
    expect(renderMarkdown(on.report)).toContain("Agent review");
    expect(on.report.coverage.notes.some((n) => n.includes("annotated 1 of"))).toBe(true);
  });
});
