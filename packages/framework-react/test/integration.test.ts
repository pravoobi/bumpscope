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
const fx = (v: string) => path.join(import.meta.dirname, "fixtures", `ui-${v}`);
const source: PackageSource = { fetch: async (n, v) => (n === "@fixture/ui" ? { "1.0.0": fx("1.0.0"), "2.0.0": fx("2.0.0") }[v] : undefined) };

const pkgJson = (ui: string) => ({ name: "app", dependencies: { react: "^18.3.1", "react-router-dom": "^6.0.0", "@fixture/ui": ui } });
const lock = (ui: string) => ({
  lockfileVersion: 3,
  packages: { "": {}, "node_modules/react": { version: "18.3.1" }, "node_modules/react-router-dom": { version: "6.0.0" }, "node_modules/@fixture/ui": { version: ui } },
});

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-react-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { jsx: "preserve", moduleResolution: "bundler", module: "esnext" } });
  w("src/main.tsx", `import { RouterProvider } from "react-router-dom";\nimport { router } from "./routes";\nimport { Providers } from "./Providers";\nexport const app = <Providers><RouterProvider router={router} /></Providers>;\n`);
  w("src/Providers.tsx", `import { formatDate } from "@fixture/ui";\nexport const Providers = ({ children }: any) => <div title={formatDate(new Date())}>{children}</div>;\n`);
  w("src/Layout.tsx", `import { useThing } from "@fixture/ui";\nimport { Outlet } from "react-router-dom";\nexport function Layout() { useThing("1"); return <Outlet />; }\n`);
  w("src/routes.tsx", `import { createBrowserRouter } from "react-router-dom";
import { Layout } from "./Layout";
import { Reports } from "./pages/Reports";
export const router = createBrowserRouter([
  { path: "/", element: <Layout />, children: [
    { index: true, lazy: () => import("./pages/Home") },
    { path: "reports", element: <Reports /> },
    { path: "settings/*", element: <div>inline</div> },
  ] },
]);
`);
  w("src/pages/Home.tsx", `import { Card } from "@fixture/ui";\nexport const Component = () => <Card />;\n`);
  w("src/pages/Reports.tsx", `import { Button } from "@fixture/ui";\nimport { Chart } from "../components/Chart";\nexport const Reports = () => <><Button legacy size="sm" variant="x" /><Chart /></>;\n`);
  w("src/components/Chart.tsx", `import { Button } from "@fixture/ui";\nexport const Chart = (p: any) => <Button {...p} />;\n`);
  w("package.json", pkgJson("^1.0.0")); w("package-lock.json", lock("1.0.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  w("package.json", pkgJson("^2.0.0")); w("package-lock.json", lock("2.0.0"));
  git("add", "-A"); git("commit", "-qm", "upgrade");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("react adapter end-to-end (committed refs)", () => {
  it("maps prop-level breakage to routes", async () => {
    const config = parseConfig({ routes: [{ kind: "react-router-object", files: ["src/routes.tsx"] }] });
    const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test") };
    const { report, exitCode } = await analyze(ctx, { base: "HEAD~1", head: "HEAD", failOn: "critical" });
    const f = (rule: string, symbol?: string) => report.findings.filter((x) => x.rule === rule && (!symbol || x.title.includes(symbol)));
    const paths = (x: { affectedRoutes: { path: string }[] }) => x.affectedRoutes.map((r) => r.path);

    // removed prop that is explicitly passed → critical, on /reports only (via Reports.tsx)
    const removed = f("prop-removed-used", "Button")[0]!;
    expect(removed).toMatchObject({ severity: "critical", confidence: "high" });
    expect(paths(removed)).toEqual(["/reports"]);
    expect(removed.evidence.some((e) => e.ref === "src/pages/Reports.tsx:3")).toBe(true);

    // required prop not passed (lazy route target resolved through import())
    const required = f("prop-made-required-not-passed", "Card")[0]!;
    expect(required).toMatchObject({ severity: "critical" });
    expect(paths(required)).toEqual(["/"]);

    // signature change in layout file → every child route; shell file → global
    const hook = f("signature-changed-used", "useThing")[0]!;
    expect(paths(hook).sort()).toEqual(["/", "/reports", "/settings/*"]); // every child of the layout
    const shell = f("signature-changed-used", "formatDate")[0]!;
    expect(shell.global).toBe(true);

    // peer range ^19 not satisfied by react 18.3.1
    expect(f("peer-dep-unsatisfied")[0]).toMatchObject({ severity: "high" });

    // route summary: /reports is critical, global findings reach all routes
    const rs = Object.fromEntries(report.routes.map((r) => [r.route.path, r.maxSeverity]));
    expect(rs["/reports"]).toBe("critical");
    expect(rs["/"]).toBe("critical");
    expect(report.coverage.routesDiscovered).toBeGreaterThanOrEqual(3);
    expect(report.complete).toBe(true);
    expect(exitCode).toBe(1);
  });

  it("is deterministic across runs", async () => {
    const config = parseConfig({ routes: [{ kind: "react-router-object", files: ["src/routes.tsx"] }] });
    const mk = () => ({ cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [reactAdapter], source, cacheDir: path.join(dir, ".cache-test") });
    const a = await analyze(mk(), { base: "HEAD~1", head: "HEAD" });
    const b = await analyze(mk(), { base: "HEAD~1", head: "HEAD" });
    expect(JSON.stringify(a.report)).toBe(JSON.stringify(b.report));
  });
});
