import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/loader";
import { comparePerf } from "../src/perf/compare";
import { staticPerfHints } from "../src/perf/hints";
import { installCommand } from "../src/perf/build";
import { packageOfModulePath, parseEsbuildMetafile, parseStats, parseViteManifest, parseWebpack, type BuildStats } from "../src/perf/stats";
import type { PackageIntel, RouteRef } from "../src/types";

const tmp = mkdtempSync(path.join(os.tmpdir(), "bumpscope-perf-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const emit = (rel: string, bytes: number) => { const p = path.join(tmp, rel); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, randomBytes(bytes)); };
const ctx = { searchDirs: [tmp], treeRoot: tmp };
const cfg = (budgets: object = {}) => parseConfig({ perf: { budgets } });

describe("package attribution", () => {
  it("handles plain, scoped, nested and pnpm paths", () => {
    expect(packageOfModulePath("node_modules/react/index.js")?.name).toBe("react");
    expect(packageOfModulePath("./node_modules/@scope/pkg/dist/a.js")?.name).toBe("@scope/pkg");
    expect(packageOfModulePath("node_modules/a/node_modules/b/x.js")).toMatchObject({ name: "b", copy: { key: "node_modules/a/node_modules/b" } });
    expect(packageOfModulePath("node_modules/.pnpm/@scope+pkg@1.2.3_react@18/node_modules/@scope/pkg/i.js")).toMatchObject({ name: "@scope/pkg", copy: { key: "@scope/pkg@1.2.3", label: "1.2.3" } });
    expect(packageOfModulePath("src/app.ts")).toBeUndefined();
  });
});

describe("stats parsers", () => {
  it("esbuild metafile: gzip from emitted files, lazy chunk, css bundle merged, packages", () => {
    emit("es/out/main.js", 3000); emit("es/out/chunk-a.js", 5000); emit("es/out/main.css", 1000);
    const s = parseEsbuildMetafile({
      inputs: {},
      outputs: {
        "es/out/main.js": { bytes: 3000, entryPoint: "src/main.tsx", cssBundle: "es/out/main.css", imports: [{ path: "es/out/chunk-a.js", kind: "dynamic-import" }], inputs: { "src/main.tsx": { bytesInOutput: 100 } } },
        "es/out/main.css": { bytes: 1000, entryPoint: "src/main.css", inputs: {} },
        "es/out/chunk-a.js": { bytes: 5000, imports: [], inputs: { "src/pages/A.tsx": { bytesInOutput: 10 }, "node_modules/lodash/index.js": { bytesInOutput: 4000 } } },
        "es/out/main.js.map": { bytes: 99999, imports: [], inputs: {} },
      },
    }, { searchDirs: [tmp], treeRoot: tmp });
    expect(s.chunks.map((c) => [c.id, c.initial])).toEqual([["es/out/main.js", true], ["es/out/chunk-a.js", false]]);
    expect(s.chunks[0]!.files).toEqual(["es/out/main.js", "es/out/main.css"]);
    expect(s.chunks[0]!.raw).toBe(4000);
    expect(s.chunks[0]!.gzip).toBeGreaterThan(3900); // random data does not compress
    expect(s.packageBytes.get("lodash")).toBe(4000);
  });
  it("webpack stats: nested/concatenated modules, loaders, initial vs async", () => {
    const s = parseWebpack({
      assets: [{ name: "main.js", size: 100 }, { name: "a.js", size: 200 }, { name: "a.js.map", size: 9 }],
      chunks: [
        { id: "main", files: ["main.js"], initial: true, entry: true, modules: [{ name: "./src/index.tsx" }] },
        { id: 7, files: ["a.js", "a.js.map"], initial: false, siblings: [7], modules: [{ name: "./src/a.tsx + 2 modules", modules: [{ name: "./src/a.tsx", size: 10 }, { name: "css-loader!./src/a.css?x", size: 5 }, { name: "./node_modules/.pnpm/dayjs@1.11.0/node_modules/dayjs/index.js", size: 50 }] }] },
      ],
    }, { searchDirs: [], treeRoot: tmp });
    expect(s.chunks.map((c) => [c.id, c.raw, c.initial, c.gzip])).toEqual([["main", 100, true, undefined], ["7", 200, false, undefined]]);
    expect(s.chunks[1]!.modules).toEqual(["src/a.tsx", "src/a.css", "node_modules/.pnpm/dayjs@1.11.0/node_modules/dayjs/index.js"]);
    expect(s.packages.get("dayjs")?.get("dayjs@1.11.0")?.label).toBe("1.11.0");
  });
  it("vite manifest: lazy entries by source file, shared chunks, css", () => {
    emit("vite/assets/index.js", 2000); emit("vite/assets/a.js", 1500); emit("vite/assets/a.css", 500); emit("vite/assets/vendor.js", 4000);
    const s = parseViteManifest({
      "src/main.tsx": { file: "assets/index.js", src: "src/main.tsx", isEntry: true, imports: ["_vendor.js"], dynamicImports: ["src/pages/A.tsx"] },
      "_vendor.js": { file: "assets/vendor.js" },
      "src/pages/A.tsx": { file: "assets/a.js", src: "src/pages/A.tsx", isDynamicEntry: true, imports: ["_vendor.js"], css: ["assets/a.css"] },
    }, { searchDirs: [path.join(tmp, "vite")], treeRoot: tmp });
    const by = Object.fromEntries(s.chunks.map((c) => [c.id, c]));
    expect(by["_vendor.js"]!.initial).toBe(true);
    expect(by["src/pages/A.tsx"]).toMatchObject({ initial: false, modules: ["src/pages/A.tsx"], files: ["assets/a.js", "assets/a.css"] });
    expect(by["src/pages/A.tsx"]!.raw).toBe(2000);
  });
  it("detects the format from content", () => {
    expect(parseStats({ outputs: {}, inputs: {} }, ctx)?.format).toBe("esbuild");
    expect(parseStats({ chunks: [] }, ctx)?.format).toBe("webpack");
    expect(parseStats({ "a.ts": { file: "a.js" } }, ctx)?.format).toBe("vite");
    expect(parseStats({ nope: 1 }, ctx)).toBeUndefined();
    expect(parseStats(null, ctx)).toBeUndefined();
  });
});

describe("budgets", () => {
  const chunk = (id: string, mods: string[], raw: number, initial = false, deps: string[] = []) => ({ id, files: [id], raw, gzip: raw, modules: mods, initial, staticImports: deps });
  const stats = (chunks: ReturnType<typeof chunk>[], pkgs: Record<string, string[]> = {}): BuildStats => ({
    format: "esbuild", chunks, notes: [], packageBytes: new Map(),
    packages: new Map(Object.entries(pkgs).map(([n, vs]) => [n, new Map(vs.map((v) => [`${n}@${v}`, { key: `${n}@${v}`, label: v }]))])),
  });
  const K = 1024;
  const routes: RouteRef[] = [
    { path: "/a", file: "src/A.tsx", source: "config" }, { path: "/a", file: "src/Layout.tsx", source: "config" },
    { path: "/b", file: "src/B.tsx", source: "config" }, { path: "/c", file: "src/C.tsx", source: "config" },
  ];
  const base = stats([chunk("main", ["src/Layout.tsx", "src/C.tsx"], 100 * K, true), chunk("a", ["src/A.tsx"], 20 * K), chunk("b", ["src/B.tsx"], 30 * K, false, ["shared"]), chunk("shared", [], 10 * K)], { dayjs: ["1.0.0"] });
  const head = stats([chunk("main", ["src/Layout.tsx", "src/C.tsx"], 104 * K, true), chunk("a", ["src/A.tsx"], 45 * K), chunk("b", ["src/B.tsx"], 31 * K, false, ["shared"]), chunk("shared", [], 11 * K)], { dayjs: ["1.0.0", "2.0.0"], zod: ["3.0.0", "4.0.0"] });

  it("flags routes over budget, counts shared static deps, ignores entry-bundled routes", () => {
    const r = comparePerf(base, head, routes, cfg());
    expect(r.routePerf.get("/a")).toMatchObject({ gzipBeforeKb: 20, gzipAfterKb: 45, deltaKb: 25, overBudget: true });
    expect(r.routePerf.get("/b")).toMatchObject({ gzipBeforeKb: 40, gzipAfterKb: 42, deltaKb: 2, overBudget: false });
    expect(r.routePerf.has("/c")).toBe(false);
    expect(r.notes.some((n) => n.includes("bundled into the entry chunk"))).toBe(true);
  });
  it("total budget and duplicates; new duplicates only", () => {
    const r = comparePerf(base, head, routes, cfg());
    expect(r.perf).toMatchObject({ totalBeforeKb: 160, totalAfterKb: 191, totalDeltaKb: 31, basis: "gzip", newDuplicates: ["dayjs", "zod"] });
    expect(r.perf.budgetsExceeded).toEqual(["total", "route:/a", "duplicate:dayjs", "duplicate:zod"]);
    expect(r.findings.every((f) => f.rule === "perf-budget-exceeded" && f.severity === "high" && f.evidence[0]!.type === "perf")).toBe(true);
    expect(r.findings.find((f) => f.title.startsWith("Route /a"))!.affectedRoutes[0]!.path).toBe("/a");
    expect(r.findings.find((f) => f.title.startsWith("Bundle grew"))!.global).toBe(true);
  });
  it("respects budget settings and the 1 KB floor for percentages", () => {
    const loose = comparePerf(base, head, routes, cfg({ totalGzipDeltaKb: 500, totalGzipDeltaPct: 500, routeGzipDeltaKb: 500, routeGzipDeltaPct: 500, newDuplicatePackages: 5 }));
    expect(loose.perf.budgetsExceeded).toEqual([]);
    const tiny = stats([chunk("main", [], 1000, true), chunk("a", ["src/A.tsx"], 10)]);
    const grown = stats([chunk("main", [], 1000, true), chunk("a", ["src/A.tsx"], 400)]);
    expect(comparePerf(tiny, grown, routes, cfg()).routePerf.get("/a")?.overBudget).toBe(false); // +3900% but < 1 KB
  });
  it("uses raw sizes when gzip is unavailable and says so", () => {
    const noGzip = (s: BuildStats): BuildStats => ({ ...s, chunks: s.chunks.map((c) => ({ ...c, gzip: undefined })) });
    const r = comparePerf(noGzip(base), noGzip(head), routes, cfg());
    expect(r.perf.basis).toBe("raw");
    expect(r.notes[0]).toMatch(/raw \(uncompressed\)/);
  });
  it("a route whose chunk is new at head is measured from zero", () => {
    const r = comparePerf(stats([chunk("main", [], 10 * K, true)]), stats([chunk("main", [], 10 * K, true), chunk("n", ["src/B.tsx"], 20 * K)]), routes, cfg());
    expect(r.routePerf.get("/b")).toMatchObject({ gzipBeforeKb: 0, gzipAfterKb: 20, overBudget: true });
  });
});

describe("static hints and install commands", () => {
  const intel = (name: string, manifest: PackageIntel["manifest"], extra: Partial<PackageIntel> = {}, bump: "minor" | "added" = "minor"): PackageIntel => ({
    change: { name, from: "1.0.0", to: "2.0.0", bump, direct: true, dependencyType: "prod", introducedBy: [], advisoriesFixed: [], isComponentLibrary: false, isCritical: false },
    api: [], manifest, tokens: [], typesAvailable: true, ...extra,
  });
  it("flags sideEffects removal, ESM entry removal, big packages and polyfills; not dev deps", () => {
    const hints = staticPerfHints([
      intel("a", [{ field: "sideEffects", before: false, after: undefined }, { field: "module", before: "esm/a.js", after: undefined }]),
      intel("b", [], { code: { from: 100 * 1024, to: 900 * 1024, format: "cjs", treeShakable: false } }),
      intel("t", [], { code: { from: 100 * 1024, to: 900 * 1024, format: "esm", treeShakable: true } }),
      intel("core-js", [], {}, "added"),
      intel("c", [], { code: { to: 50 * 1024, format: "cjs", treeShakable: false } }),
      { ...intel("d", [{ field: "sideEffects", before: false, after: true }]), change: { ...intel("d", []).change, dependencyType: "dev" } },
    ]);
    expect(hints.map((h) => `${h.package}:${h.evidence[0]!.ref.split(":").pop()}`).sort()).toEqual(["a:module", "a:sideEffects", "b:size", "core-js:polyfill"]);
    expect(hints.every((h) => h.severity === "low")).toBe(true);
  });
  it("install is frozen and script-free by default", () => {
    expect(installCommand("npm", false)).toBe("npm ci --ignore-scripts");
    expect(installCommand("pnpm", false)).toBe("pnpm install --frozen-lockfile --ignore-scripts");
    expect(installCommand("yarn-berry", false)).toContain("--mode=skip-build");
    expect(installCommand("npm", true)).toBe("npm ci");
  });
});
