import { describe, expect, it } from "vitest";
import { MARKER, renderHtml, renderMarkdown, renderTerminal } from "../src";
import type { Finding, Report } from "../src";

const finding = (i: number): Finding => ({
  id: String(i), package: `p${i}`, rule: "minor-patch-used", severity: "low", confidence: "low", title: `p${i} | "x" <b>`,
  affectedRoutes: [], affectedComponents: [], global: false, evidence: [{ type: "lockfile", ref: "r", text: "x".repeat(200) }],
});
const report = (n: number): Report => ({
  schemaVersion: 1, tool: { name: "bumpscope", version: "0" },
  changeSet: { base: "a", head: "WORKTREE", packageManager: "npm", changes: [] },
  findings: Array.from({ length: n }, (_, i) => finding(i)), routes: [],
  coverage: { packagesAnalyzed: n, packagesWithoutTypes: [], unresolvedImports: 0, routesDiscovered: 0, notes: ["note"] }, complete: true,
});

describe("reporters", () => {
  it("markdown starts with marker and respects the size cap", () => {
    const md = renderMarkdown(report(1000), 20_000);
    expect(md.startsWith(MARKER)).toBe(true);
    expect(md.length).toBeLessThanOrEqual(20_000);
    expect(md).toContain("omitted");
  });
  it("empty report says no evidence, never safe", () => {
    expect(renderMarkdown(report(0))).toContain("No evidence found within supported surface");
    expect(renderTerminal(report(0))).toContain("No evidence found within supported surface");
  });
  it("html escapes content and is self-contained", () => {
    const html = renderHtml(report(1));
    expect(html).not.toContain("<b>\"");
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3)/);
  });
});

import { ReportSchema } from "../src";
describe("report contract", () => {
  it("a generated report validates against the public schema", () => {
    expect(ReportSchema.safeParse(report(3)).success).toBe(true);
  });
});

describe("route sections", () => {
  const withRoutes = (): Report => {
    const r = report(2);
    r.findings[0]!.severity = "critical";
    r.routes = [{ route: { path: "/reports", file: "src/R.tsx", source: "config" }, maxSeverity: "critical", findings: [r.findings[0]!.id] }];
    return r;
  };
  it("all reporters list routes", () => {
    const r = withRoutes();
    expect(renderTerminal(r)).toContain("/reports");
    expect(renderMarkdown(r)).toContain("<code>/reports</code>");
    expect(renderHtml(r)).toContain("/reports");
  });
  it("markdown with routes still respects the cap", () => {
    const r = withRoutes();
    for (let i = 0; i < 100; i++) r.routes.push({ ...r.routes[0]!, route: { path: `/r${i}`, file: "f", source: "config" } });
    expect(renderMarkdown(r, 10_000).length).toBeLessThanOrEqual(10_000);
  });
});

import { parseConfig, playwrightSelection, renderCodeQuality, routeTags } from "../src";
describe("playwright + code quality outputs", () => {
  const mk = (over: Partial<Report> = {}): Report => {
    const r = report(2);
    r.findings[0] = { ...r.findings[0]!, id: "a", severity: "critical", evidence: [{ type: "usage", ref: "src/pages/R.tsx:12", text: "x" }] };
    r.routes = [
      { route: { path: "/reports", file: "f", source: "config" }, maxSeverity: "critical", findings: ["a"] },
      { route: { path: "/users/:id", file: "f", source: "config" }, maxSeverity: "low", findings: ["b"] },
      { route: { path: "/quiet", file: "f", source: "config" }, maxSeverity: "info", findings: ["c"] },
    ];
    return { ...r, ...over };
  };
  it("selects affected routes by convention tag and custom tags, skipping info-only routes", () => {
    const cfg = parseConfig({ tags: { "/reports": ["@smoke-reports"] } });
    const sel = playwrightSelection(mk(), cfg);
    expect(sel.runAll).toBe(false);
    expect(sel.routes.map((r) => r.path)).toEqual(["/reports", "/users/:id"]);
    expect(sel.tags).toEqual(["@route:/reports", "@route:/users/:id", "@smoke-reports"]);
    expect(new RegExp(sel.grep).test("checkout @route:/users/:id")).toBe(true);
    expect(new RegExp(sel.grep).test("unrelated @route:/quiet")).toBe(false);
  });
  it("escapes regex characters in the grep", () => {
    const r = mk();
    r.routes[0]!.route.path = "/a.b(c)+";
    expect(new RegExp(playwrightSelection(r, parseConfig({})).grep).test("@route:/a.b(c)+")).toBe(true);
  });
  it("recommends running everything when a global finding exists", () => {
    const r = mk();
    r.findings[1] = { ...r.findings[1]!, global: true, severity: "high" };
    const sel = playwrightSelection(r, parseConfig({}));
    expect(sel).toMatchObject({ runAll: true, grep: "" });
    expect(sel.reason).toMatch(/global/);
  });
  it("routeTags always includes the convention tag", () => expect(routeTags("/x", { tags: {} })).toEqual(["@route:/x"]));
  it("GitLab code quality: severity mapping, usage location, stable fingerprints", () => {
    const out = JSON.parse(renderCodeQuality(mk().findings));
    expect(out[0]).toMatchObject({ severity: "critical", check_name: "minor-patch-used", location: { path: "src/pages/R.tsx", lines: { begin: 12 } } });
    expect(out[1].location).toEqual({ path: "package.json", lines: { begin: 1 } }); // no usage site → manifest
    expect(out[0].fingerprint).toBe(JSON.parse(renderCodeQuality(mk().findings))[0].fingerprint);
    expect(out[0].fingerprint).not.toBe(out[1].fingerprint);
  });
});
