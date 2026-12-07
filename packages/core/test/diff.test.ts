import { describe, expect, it } from "vitest";
import { classifyBump, diffVersions, introducedByPaths } from "../src/changes/diff";
import { emptyLockfile, addEdge } from "../src/lockfiles";

const m = (o: Record<string, string[]>) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));

describe("classifyBump", () => {
  it.each([
    ["1.0.0", "2.0.0", "major"], ["1.0.0", "1.1.0", "minor"], ["1.0.0", "1.0.1", "patch"],
    ["1.0.0", "2.0.0-beta.1", "prerelease"], [undefined, "1.0.0", "added"], ["1.0.0", undefined, "removed"],
    ["^1.0.0", "^2.0.0", "major"], ["workspace:*", "1.0.0", "replaced"], ["1.0.0", "1.0.0", undefined],
  ] as const)("%s → %s = %s", (f, t, k) => expect(classifyBump(f, t)).toBe(k));
});

describe("diffVersions", () => {
  it("detects add/remove/upgrade and ignores identical", () => {
    const d = diffVersions(m({ a: ["1.0.0"], b: ["1.0.0"], c: ["1.0.0"] }), m({ a: ["2.0.0"], c: ["1.0.0"], d: ["1.0.0"] }));
    expect(d).toEqual([{ name: "a", from: "1.0.0", to: "2.0.0" }, { name: "b", from: "1.0.0", to: undefined }, { name: "d", from: undefined, to: "1.0.0" }]);
  });
  it("pairs multiple versions by major", () => {
    const d = diffVersions(m({ x: ["1.0.0", "2.0.0"] }), m({ x: ["1.1.0", "2.0.0"] }));
    expect(d).toEqual([{ name: "x", from: "1.0.0", to: "1.1.0" }]);
    const e = diffVersions(m({ x: ["1.0.0", "2.0.0"] }), m({ x: ["1.1.0", "2.1.0"] }));
    expect(e.map((z) => `${z.from}>${z.to}`)).toEqual(["1.0.0>1.1.0", "2.0.0>2.1.0"]);
  });
});

describe("introducedByPaths", () => {
  it("finds shortest path from direct deps", () => {
    const l = emptyLockfile("npm");
    addEdge(l, "app-dep", "mid"); addEdge(l, "mid", "leaf"); addEdge(l, "other", "leaf"); addEdge(l, "other", "mid");
    const paths = introducedByPaths(l, new Set(["app-dep", "other"]), "leaf");
    expect(paths).toContainEqual(["other", "leaf"]);
    expect(paths).toContainEqual(["app-dep", "mid", "leaf"]);
  });
  it("terminates on cycles", () => {
    const l = emptyLockfile("npm");
    addEdge(l, "a", "b"); addEdge(l, "b", "a"); addEdge(l, "root", "a");
    expect(introducedByPaths(l, new Set(["root"]), "b")).toEqual([["root", "a", "b"]]);
  });
});
