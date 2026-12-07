import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, type PackageSource } from "@bumpscope/core";
import { vueAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};
const fx = (v: string) => path.join(import.meta.dirname, "fixtures", `ui-vue-${v}`);
const source: PackageSource = { fetch: async (n, v) => (n === "@fixture/ui-vue" ? { "1.0.0": fx("1.0.0"), "2.0.0": fx("2.0.0") }[v] : undefined) };
const pkgJson = (v: string) => ({ name: "app", dependencies: { vue: "^3.5.0", "vue-router": "^4.0.0", "@fixture/ui-vue": v } });
const lock = (v: string) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/vue": { version: "3.5.0" }, "node_modules/vue-router": { version: "4.4.0" }, "node_modules/@fixture/ui-vue": { version: v } } });

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-vue-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { moduleResolution: "bundler", module: "esnext", paths: { "@/*": ["./src/*"] } } });
  w("src/main.ts", `import { createApp } from "vue";\nimport App from "./App.vue";\nimport router from "./router";\ncreateApp(App).use(router).mount("#app");\n`);
  w("src/App.vue", `<template><div><router-view /></div></template>\n`);
  w("src/router/index.ts", `import { createRouter, createWebHistory } from "vue-router";\nimport Home from "@/pages/Home.vue";\nconst routes = [\n  { path: "/", component: Home },\n  { path: "/settings", component: () => import("@/pages/Settings.vue") },\n  { path: "/reports", component: () => import("@/pages/Reports.vue"), children: [{ path: "archive", component: () => import("@/pages/Archive.vue") }] },\n  { path: "/old", redirect: "/" },\n];\nexport default createRouter({ history: createWebHistory(), routes });\n`);
  // explicit import in <script setup>, props via attributes, :bind, v-model, @event
  w("src/pages/Home.vue", `<script setup lang="ts">\nimport { UiButton, UiCard } from "@fixture/ui-vue";\nimport { ref } from "vue";\nconst n = ref(1);\n</script>\n\n<template>\n  <UiCard title="Hi">\n    <ui-button size="sm" label="Go" @click="n++">go</ui-button>\n  </UiCard>\n</template>\n`);
  // composable with options + a function called from the template
  w("src/pages/Settings.vue", `<script setup lang="ts">\nimport { useToast, formatMoney } from "@fixture/ui-vue";\nconst toast = useToast({ duration: 3000 });\n</script>\n<template><p @click="toast.show('x')">{{ formatMoney(5) }}</p></template>\n`);
  // Options API registration under another name
  w("src/pages/Reports.vue", `<script lang="ts">\nimport { UiCard } from "@fixture/ui-vue";\nexport default { components: { ReportCard: UiCard }, data() { return { o: {} }; } };\n</script>\n<template><div><report-card title="Q" /><router-view /></div></template>\n`);
  // no import at all: registered globally / auto-imported (matched to the changed library by name)
  w("src/pages/Archive.vue", `<template><ui-old a="1" /></template>\n`);
  // untouched by the upgrade: only passes props that still exist
  w("package.json", pkgJson("^1.0.0")); w("package-lock.json", lock("1.0.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  w("package.json", pkgJson("^2.0.0")); w("package-lock.json", lock("2.0.0"));
  git("add", "-A"); git("commit", "-qm", "upgrade");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Vue adapter end to end", () => {
  it("maps .vue template usages, composables and routes to findings", async () => {
    const config = parseConfig({ framework: "vue", entries: ["src/main.ts"], routes: [{ kind: "vue-router", files: ["src/router/index.ts"] }] });
    const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [vueAdapter], source, cacheDir: path.join(dir, ".cache-test") };
    const { report } = await analyze(ctx, { base: "HEAD~1", head: "HEAD" });
    const routes = (f?: { affectedRoutes: { path: string }[] }) => f?.affectedRoutes.map((r) => r.path).sort();
    const by = (rule: string, title: RegExp) => report.findings.find((f) => f.rule === rule && title.test(f.title));

    expect(report.routes.map((r) => r.route.path).sort()).toEqual(["/", "/reports", "/reports/archive", "/settings"]);
    // <ui-button size="sm" label="Go" @click> : size type changed, label and onClick removed
    const removed = report.findings.filter((f) => f.rule === "prop-removed-used");
    const btn = removed.find((f) => f.title.includes("UiButton"));
    expect(btn).toMatchObject({ severity: "critical" });
    expect(btn!.title).toMatch(/label/);
    expect(btn!.title).toMatch(/onClick/);
    expect(routes(btn)).toContain("/");
    expect(btn!.evidence.some((e) => e.type === "usage" && /Home\.vue:\d+/.test(e.ref + e.text))).toBe(true);
    // <ui-old> has no import (global registration / auto-import): matched to the removed library component by name
    const old = report.findings.find((f) => f.rule === "api-removed-used" && f.title.includes("UiOld"));
    expect(old).toMatchObject({ severity: "critical" });
    expect(routes(old)).toContain("/reports/archive");
    // UiCard gained a required prop: Home and the Options-API alias <report-card> pass only title
    const req = by("prop-made-required-not-passed", /UiCard/);
    expect(routes(req)).toEqual(["/", "/reports", "/reports/archive"]); // the archive route renders inside the /reports layout
    // composable option removed and passed; function gained a required parameter
    expect(by("prop-removed-used", /useToast\(\) option\(s\) removed and passed: duration/)).toBeDefined();
    const money = report.findings.find((f) => f.package === "@fixture/ui-vue" && /formatMoney/.test(f.title));
    expect(routes(money)).toEqual(["/settings"]);
    expect(report.findings.every((f) => f.evidence.length > 0)).toBe(true);
  }, 60_000);
});
