import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig, type SourceSnapshot } from "@bumpscope/core";
import { angularAdapter, createScanner, parseSelector, selectorMatches } from "../src";

describe("selectors", () => {
  it("parses element, attribute and combined selectors", () => {
    expect(parseSelector("ui-button, a[ui-button]:not(.x), [uiTooltip]")).toEqual([
      { element: "ui-button", attrs: [] }, { element: "a", attrs: ["ui-button"] }, { attrs: ["uiTooltip"] },
    ]);
    expect(parseSelector("|uiDate")).toEqual([{ attrs: [], pipe: "uiDate" }]);
  });
  it("matches by site kind", () => {
    const alts = parseSelector("ui-button, button[uiButton]");
    expect(selectorMatches(alts, "element", "ui-button")).toBe(true);
    expect(selectorMatches(alts, "element", "button")).toBe(false); // needs the attribute
    expect(selectorMatches(alts, "attr", "uiButton")).toBe(true);
    expect(selectorMatches(alts, "pipe", "ui-button")).toBe(false);
  });
});

describe("template scanner", () => {
  let scanTemplate: Awaited<ReturnType<typeof createScanner>>;
  beforeAll(async () => { scanTemplate = await createScanner(); });
  const names = (t: string) => scanTemplate(t, "t.html").sites.map((s) => `${s.kind}:${s.name}`);
  it("reads elements, bound inputs, outputs and pipes", () => {
    const { sites } = scanTemplate(`<ui-button size="sm" [disabled]="d" (clicked)="go()" [(value)]="v">{{ x | uiDate }}</ui-button>`, "t.html");
    const el = sites.find((s) => s.kind === "element" && s.name === "ui-button")!;
    expect(el.props).toEqual(["(clicked)", "(valueChange)", "disabled", "size", "value"]);
    expect(sites.some((s) => s.kind === "pipe" && s.name === "uiDate")).toBe(true);
  });
  it("sees through control-flow blocks and structural directives", () => {
    const n = names(`@if (a | async) { <ui-card /> } @else { <p>x</p> }\n@for (i of xs | uiSort; track i) { <ui-item *uiRepeat="3" /> }\n@switch (k | uiKind) { @case (1) { <ui-one /> } }`);
    expect(n).toEqual(expect.arrayContaining(["element:ui-card", "pipe:async", "pipe:uiSort", "element:ui-item", "attr:uiRepeat", "pipe:uiKind", "element:ui-one"]));
  });
  it("reports 1-based-able positions and survives broken markup", () => {
    const { sites } = scanTemplate(`<div>\n  <ui-card></ui-card>\n</div>`, "t.html");
    expect(sites.find((s) => s.name === "ui-card")).toMatchObject({ line: 1, col: 2 });
    expect(() => scanTemplate(`<ui-card <div @if(`, "bad.html")).not.toThrow();
  });
});

const snapshot = (files: Record<string, string>): SourceSnapshot => ({ files: new Map(Object.entries(files)), assets: new Map() });
const cfg = (files: string[]) => parseConfig({ framework: "angular", routes: [{ kind: "angular-router", files }] });

describe("route extraction", () => {
  const analyze = (files: Record<string, string>, entry = "src/routes.ts") => angularAdapter.analyzeSource(snapshot(files), { packages: new Set(), config: cfg([entry]) });

  it("handles nesting, spreads, default exports, redirects and wildcard routes", async () => {
    const a = await analyze({
      "src/routes.ts": `import { Routes } from "@angular/router";
import { Shell } from "./shell";
import { Child } from "./child";
import { extra } from "./extra";
export const routes: Routes = [
  { path: "", pathMatch: "full", redirectTo: "app" },
  { path: "app", component: Shell, children: [{ path: "child", component: Child }, { path: "lazy", loadChildren: () => import("./lazy.routes") }] },
  ...extra,
  { path: "**", component: Child },
];`,
      "src/shell.ts": `import { Component } from "@angular/core";\n@Component({ selector: "x-shell", template: "" }) export class Shell {}`,
      "src/child.ts": `import { Component } from "@angular/core";\n@Component({ selector: "x-child", template: "" }) export class Child {}`,
      "src/extra.ts": `import { Child } from "./child";\nexport const extra = [{ path: "extra", component: Child }];`,
      "src/lazy.routes.ts": `import { Child } from "./child";\nexport default [{ path: "", component: Child }, { path: "deep", component: Child }];`,
    });
    const paths = [...new Set(a.routes.map((r) => r.path))].sort();
    expect(paths).toEqual(["/**", "/app", "/app/child", "/app/lazy", "/app/lazy/deep", "/extra"].sort());
    // Children of the shell route are also affected by the shell (layout) file.
    expect(a.routes.some((r) => r.path === "/app/child" && r.file === "src/shell.ts")).toBe(true);
    expect(a.notes.filter((n) => !/bootstrap/.test(n))).toEqual([]);
  });

  it("notes non-literal loadChildren and missing files instead of failing", async () => {
    const a = await angularAdapter.analyzeSource(snapshot({ "src/routes.ts": `export const routes = [{ path: "a", loadChildren: () => load() }];` }), { packages: new Set(), config: cfg(["src/routes.ts", "nope.ts"]) });
    expect(a.notes.join("\n")).toMatch(/not a literal import/);
    expect(a.notes.join("\n")).toMatch(/Route file nope\.ts not found/);
  });

  it("treats the bootstrapped component and app-root as global", async () => {
    const a = await angularAdapter.analyzeSource(snapshot({
      "src/main.ts": `import { bootstrapApplication } from "@angular/platform-browser";\nimport { App } from "./app";\nbootstrapApplication(App);`,
      "src/app.ts": `import { Component } from "@angular/core";\n@Component({ selector: "app-root", template: "" }) export class App {}`,
    }), { packages: new Set(), config: cfg([]) });
    expect(a.globalFiles).toEqual(["src/app.ts"]);
  });
});

describe("module graph", () => {
  it("links component → templateUrl → child components and styles", async () => {
    const files = new Map([
      ["src/page.ts", `import { Component } from "@angular/core";\n@Component({ selector: "x-page", templateUrl: "./page.html", styleUrl: "./page.scss" }) export class Page {}`],
      ["src/card.ts", `import { Component } from "@angular/core";\n@Component({ selector: "x-card", template: "<b></b>" }) export class Card {}`],
    ]);
    const a = await angularAdapter.analyzeSource({ files, assets: new Map([["src/page.html", "<x-card></x-card>"]]) }, { packages: new Set(), config: cfg([]) });
    expect(a.graph.get("src/page.ts")).toEqual(["src/page.html", "src/page.scss"]);
    expect(a.graph.get("src/page.html")).toEqual(["src/card.ts"]);
  });
});
