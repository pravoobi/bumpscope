import path from "node:path";
import { describe, expect, it } from "vitest";
import { describeApi, diffApi, extractChangelog, resolveEntries } from "@bumpscope/core";
import { reactComponents } from "../src";

const dir = (v: string) => path.join(import.meta.dirname, "fixtures", `ui-${v}`);
const surface = (v: string) => {
  const pkg = JSON.parse(require("node:fs").readFileSync(path.join(dir(v), "package.json"), "utf8"));
  return describeApi(resolveEntries(dir(v), pkg).entries, { detector: reactComponents });
};

describe("API diff", () => {
  const changes = diffApi("@fixture/ui", surface("1.0.0"), surface("2.0.0"));
  const by = (s: string) => changes.filter((c) => c.symbol === s);

  it("detects components and diffs props member by member", () => {
    expect(by("Button")[0]).toMatchObject({ kind: "signature-changed", props: { removed: ["legacy"], madeRequired: ["variant"], typeChanged: ["size"] } });
    expect(by("Card")[0]).toMatchObject({ kind: "made-required", props: { removed: [], madeRequired: ["subtitle", "title"] } });
  });
  it("diffs function signatures ignoring parameter names", () => {
    expect(by("useThing")[0]!.kind).toBe("signature-changed");
    expect(by("formatDate")[0]!.detail).toContain("(Date, string) => string");
    expect(by("stable").map((c) => c.kind)).toEqual(["deprecated"]); // rename of a param is not a signature change
  });
  it("detects removed exports", () => {
    expect(by("oldFn")[0]).toMatchObject({ kind: "removed", entry: "@fixture/ui" });
  });
  it("extracts breaking changelog lines between versions only", () => {
    const cl = extractChangelog(dir("2.0.0"), "1.0.0", "2.0.0")!;
    expect(cl.breakingLines.join("\n")).toContain("legacy");
    expect(cl.excerpt).not.toContain("unrelated");
  });
});
