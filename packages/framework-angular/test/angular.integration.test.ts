import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyze, createGitService, createLogger, parseConfig, type PackageSource } from "@bumpscope/core";
import { angularAdapter } from "../src";

let dir: string;
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" });
const w = (f: string, c: string | object) => {
  mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
  writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c, null, 2));
};
const fx = (n: string) => path.join(import.meta.dirname, "fixtures", n);
const dirs: Record<string, string> = {
  "@fixture/ng-ui@1.0.0": fx("ng-ui-1.0.0"), "@fixture/ng-ui@2.0.0": fx("ng-ui-2.0.0"),
  "@angular/core@17.0.0": fx("ng-core-17"), "@angular/core@18.0.0": fx("ng-core-18"),
};
const source: PackageSource = { fetch: async (n, v) => dirs[`${n}@${v}`] };

const pkgJson = (ui: string, core: string) => ({ name: "app", dependencies: { "@angular/core": core, "@fixture/ng-ui": ui } });
const lock = (ui: string, core: string) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/@angular/core": { version: core }, "node_modules/@fixture/ng-ui": { version: ui } } });

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-ng-"));
  git("init", "-q", "-b", "main");
  w("tsconfig.json", { compilerOptions: { moduleResolution: "bundler", module: "esnext", experimentalDecorators: true } });
  w("src/main.ts", `import { bootstrapApplication } from "@angular/platform-browser";\nimport { AppComponent } from "./app/app.component";\nimport { appConfig } from "./app/app.config";\nbootstrapApplication(AppComponent, appConfig);\n`);
  w("src/app/app.config.ts", `import { provideRouter } from "@angular/router";\nimport { routes } from "./app.routes";\nexport const appConfig = { providers: [provideRouter(routes)] };\n`);
  w("src/app/app.routes.ts", `import { Routes } from "@angular/router";
import { ReportsComponent } from "./reports/reports.component";
export const routes: Routes = [
  { path: "", loadComponent: () => import("./home/home.component").then((m) => m.HomeComponent) },
  { path: "reports", component: ReportsComponent },
  { path: "admin", loadChildren: () => import("./admin/admin.routes").then((m) => m.ADMIN_ROUTES) },
  { path: "legacy", loadChildren: () => import("./legacy/legacy.module").then((m) => m.LegacyModule) },
  { path: "old", redirectTo: "reports", pathMatch: "full" },
];\n`);
  w("src/app/app.component.ts", `import { Component } from "@angular/core";\nimport { ButtonComponent } from "@fixture/ng-ui";\n@Component({ selector: "app-root", standalone: true, imports: [ButtonComponent], templateUrl: "./app.component.html" })\nexport class AppComponent {}\n`);
  w("src/app/app.component.html", `<header><ui-button size="sm">menu</ui-button><ui-badge /></header>\n<router-outlet />\n`);
  w("src/app/home/home.component.ts", `import { Component } from "@angular/core";\nimport { CardComponent } from "@fixture/ng-ui";\n@Component({\n  selector: "app-home",\n  standalone: true,\n  imports: [CardComponent],\n  template: \`\n    <ui-card heading="Welcome">hi</ui-card>\n  \`,\n})\nexport class HomeComponent {}\n`);
  w("src/app/reports/reports.component.ts", `import { Component } from "@angular/core";\nimport { ButtonComponent, DatePipe } from "@fixture/ng-ui";\nimport { WidgetComponent } from "../widget/widget.component";\n@Component({ selector: "app-reports", standalone: true, imports: [ButtonComponent, DatePipe, WidgetComponent], templateUrl: "./reports.component.html" })\nexport class ReportsComponent { d = new Date(); go() {} }\n`);
  w("src/app/reports/reports.component.html", `<ui-button size="sm" variant="primary" legacy (clicked)="go()">Go</ui-button>\n<p>{{ d | uiDate: "short" }}</p>\n@if (d) {\n  <app-widget />\n}\n`);
  w("src/app/widget/widget.component.ts", `import { Component } from "@angular/core";\nimport { TooltipDirective } from "@fixture/ng-ui";\n@Component({ selector: "app-widget", standalone: true, imports: [TooltipDirective], template: \`<span uiTooltip="hi" [position]="'top'">w</span>\` })\nexport class WidgetComponent {}\n`);
  w("src/app/admin/admin.routes.ts", `import { Routes } from "@angular/router";\nimport { UsersComponent } from "./users.component";\nexport const ADMIN_ROUTES: Routes = [{ path: "users", component: UsersComponent }];\n`);
  w("src/app/admin/users.component.ts", `import { Component } from "@angular/core";\n@Component({ selector: "app-users", standalone: true, template: \`<h1>users</h1>\` })\nexport class UsersComponent {}\n`);
  w("src/app/legacy/legacy.module.ts", `import { NgModule } from "@angular/core";\nimport { RouterModule } from "@angular/router";\nimport { UiModule } from "@fixture/ng-ui";\nimport { LegacyComponent } from "./legacy.component";\n@NgModule({ declarations: [LegacyComponent], imports: [UiModule, RouterModule.forChild([{ path: "", component: LegacyComponent }])] })\nexport class LegacyModule {}\n`);
  w("src/app/legacy/legacy.component.ts", `import { Component } from "@angular/core";\n@Component({ selector: "app-legacy", templateUrl: "./legacy.component.html" })\nexport class LegacyComponent {}\n`);
  w("src/app/legacy/legacy.component.html", `<ui-button legacy variant="x">old</ui-button>\n`);
  w("package.json", pkgJson("^1.0.0", "^17.0.0")); w("package-lock.json", lock("1.0.0", "17.0.0"));
  git("add", "-A"); git("commit", "-qm", "base");
  w("package.json", pkgJson("^2.0.0", "^18.0.0")); w("package-lock.json", lock("2.0.0", "18.0.0"));
  git("add", "-A"); git("commit", "-qm", "upgrade");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = async () => {
  const config = parseConfig({ framework: "angular", routes: [{ kind: "angular-router", files: ["src/app/app.routes.ts"] }] });
  const ctx = { cwd: dir, config, git: createGitService(dir), log: createLogger({ quiet: true }), tool: { name: "bumpscope", version: "t" }, adapters: [angularAdapter], source, cacheDir: path.join(dir, ".cache-test") };
  return (await analyze(ctx, { base: "HEAD~1", head: "HEAD" })).report;
};

describe("Angular end to end", () => {
  it("maps template usages of selectors, pipes and directives to routes", async () => {
    const report = await run();
    expect(report.routes.map((r) => r.route.path).sort()).toEqual(["/", "/admin/users", "/legacy", "/reports"]);
    const ui = report.findings.filter((f) => f.package === "@fixture/ng-ui");
    const by = (rule: string, text: string) => ui.find((f) => f.rule === rule && f.title.includes(text));
    const paths = (f?: { affectedRoutes: { path: string }[] }) => f?.affectedRoutes.map((r) => r.path).sort();

    // `legacy` input and `(clicked)` output removed from <ui-button>: used in the reports page and in the NgModule-declared legacy page.
    const removed = ui.filter((f) => f.rule === "prop-removed-used");
    expect(removed.map((f) => f.title).join("\n")).toMatch(/ButtonComponent/);
    const btn = removed.find((f) => f.title.includes("ButtonComponent"))!;
    expect(paths(btn)).toEqual(["/legacy", "/reports"]);
    expect(btn.evidence.map((e) => e.text).join(" ")).toMatch(/legacy/);

    // <ui-card> removed: used by an inline template on the home route.
    const card = by("api-removed-used", "CardComponent");
    expect(card?.severity).toBe("critical");
    expect(paths(card)).toEqual(["/"]);
    expect(card?.evidence.find((e) => e.type === "usage")?.text).toMatch(/home\.component\.ts:\d+/);

    // `variant` became required: <ui-button> in the root component does not pass it → global.
    const required = ui.find((f) => f.rule === "prop-made-required-not-passed" && f.title.includes("BadgeComponent"));
    expect(required).toBeDefined();
    expect(required?.global).toBe(true);

    // Directive input type and pipe signature changes reach the reports page through the widget component.
    expect(by("prop-type-changed-used", "TooltipDirective")).toBeDefined();
    expect(paths(by("prop-type-changed-used", "TooltipDirective"))).toEqual(["/reports"]);
    expect(paths(by("prop-type-changed-used", "DatePipe"))).toEqual(["/reports"]);

    // @angular/core is critical for Angular apps without any user config.
    const core = report.findings.find((f) => f.package === "@angular/core" && f.rule === "critical-package-major");
    expect(core?.global).toBe(true);
    expect(report.findings.every((f) => f.evidence.length > 0)).toBe(true);
  });
});

