import { describe, expect, it } from "vitest";
import { compareLighthouse, loadablePaths, median, parseConfig, parseLighthouse } from "../src";

const side = (path: string, lcp: number[], tbt = 100, cls = 0.01) => ({ routes: [{ path, url: path, runs: lcp.map((l) => ({ lcpMs: l, tbtMs: tbt, cls })) }] });
const cfg = parseConfig({});

describe("lighthouse helpers", () => {
  it("median handles odd and even counts", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
  });
  it("parses the three audits and rejects incomplete reports", () => {
    const a = (numericValue: number) => ({ numericValue });
    expect(parseLighthouse({ audits: { "largest-contentful-paint": a(1), "total-blocking-time": a(2), "cumulative-layout-shift": a(0.1) } })).toEqual({ lcpMs: 1, tbtMs: 2, cls: 0.1 });
    expect(parseLighthouse({ audits: { "largest-contentful-paint": a(1) } })).toBeUndefined();
    expect(parseLighthouse(null)).toBeUndefined();
  });
  it("skips parameterised, wildcard and mf routes, honours overrides, dedupes and caps", () => {
    const r = loadablePaths(["/a", "/u/:id", "/x/*", "mf:remote/Widget", "/b", "/c"], { "/u/:id": "/u/1" }, 3);
    expect(r.paths.map((p) => p.url)).toEqual(["/a", "/u/1", "/b"]);
    expect(r.skipped).toEqual(["/x/*", "mf:remote/Widget"]);
  });
  it("uses the median so one noisy run does not trigger a regression", () => {
    const noisy = compareLighthouse(side("/a", [1000, 1000, 1000]), side("/a", [1100, 1100, 3000]), [], cfg);
    expect(noisy.findings).toEqual([]);
    expect(noisy.rows[0]!.lcpMs).toEqual({ before: 1000, after: 1100 });
  });
  it("flags each metric past its budget and notes routes measured on one side only", () => {
    const c = compareLighthouse(side("/a", [1000]), { routes: [...side("/a", [1600], 400, 0.2).routes, ...side("/b", [1]).routes] }, [], cfg);
    expect(c.rows[0]!.overBudget).toEqual(["lcp", "tbt", "cls"]);
    expect(c.findings[0]).toMatchObject({ rule: "perf-lighthouse-regression", severity: "medium" });
    expect(c.notes).toEqual(["Lighthouse: /b was measured at head only."]);
  });
});
