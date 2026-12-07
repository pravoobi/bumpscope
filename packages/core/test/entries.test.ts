import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveEntries } from "../src";

let dir: string;
const w = (f: string, c: string) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), c); };
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-entries-"));
  w("index.d.ts", ""); w("button/index.d.ts", ""); w("card/Card.d.ts", ""); w("card/package.json", JSON.stringify({ types: "Card.d.ts" })); w("util.d.ts", "");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const names = (r: { entries: { entry: string }[] }) => r.entries.map((e) => e.entry).sort();

describe("subpaths of the app's own imports", () => {
  it("expands a wildcard exports pattern only for the used subpaths", () => {
    const pkg = { name: "lib", exports: { ".": { types: "./index.d.ts" }, "./*": { types: "./*/index.d.ts" } } };
    expect(names(resolveEntries(dir, pkg, ["lib/button", "lib/missing", "other/x"]))).toEqual(["lib", "lib/button"]);
    expect(resolveEntries(dir, pkg).skippedPatterns).toEqual(["./*"]);
    expect(resolveEntries(dir, pkg, ["lib/button"]).skippedPatterns).toEqual([]);
  });
  it("resolves used subpaths of a package without exports: a folder manifest, a folder index or a file", () => {
    expect(names(resolveEntries(dir, { name: "lib", types: "index.d.ts" }, ["lib/card", "lib/button", "lib/util", "lib/nope"]))).toEqual(["lib", "lib/button", "lib/card", "lib/util"]);
  });
  it("does not widen packages that declare exports", () => {
    expect(names(resolveEntries(dir, { name: "lib", exports: { ".": "./index.d.ts" } }, ["lib/button"]))).toEqual(["lib"]);
  });
});
