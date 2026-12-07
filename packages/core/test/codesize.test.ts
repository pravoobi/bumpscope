import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { codeSize } from "../src";

let root: string;
const make = (name: string, files: Record<string, number>) => {
  const d = path.join(root, name);
  for (const [f, n] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    writeFileSync(path.join(d, f), "x".repeat(n));
  }
  return d;
};
beforeAll(() => { root = mkdtempSync(path.join(os.tmpdir(), "bumpscope-code-")); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("codeSize", () => {
  it("counts one module format of a dual package, ignoring maps, typings, docs and tests", () => {
    const d = make("dual", {
      "index.js": 5000, "index.d.ts": 4000, "index.js.map": 9000, // CJS
      "esm/index.js": 3000, "esm/util.mjs": 1000, "esm/index.d.ts": 800,
      "README.md": 7000, "docs/guide.js": 6000, "__tests__/a.js": 6000,
    });
    const r = codeSize(d, { sideEffects: false, module: "esm/index.js" });
    expect(r).toEqual({ bytes: 4000, format: "esm", treeShakable: true });
  });

  it("falls back to CommonJS, then to UMD bundles", () => {
    expect(codeSize(make("cjs", { "lib/a.js": 100, "lib/b.js": 50 }), {})).toEqual({ bytes: 150, format: "cjs", treeShakable: false });
    expect(codeSize(make("umd", { "dist/x.umd.js": 70, "dist/x.min.js": 30 }), {})).toEqual({ bytes: 100, format: "umd", treeShakable: false });
  });

  it("is only tree-shakable with an ESM build and a sideEffects declaration", () => {
    const d = make("esmonly", { "index.mjs": 10 });
    expect(codeSize(d, { type: "module" }).treeShakable).toBe(false); // sideEffects not declared
    expect(codeSize(d, { sideEffects: ["./polyfill.js"], exports: { import: "./index.mjs" } }).treeShakable).toBe(true);
    expect(codeSize(make("cjsonly", { "index.js": 10 }), { sideEffects: false }).treeShakable).toBe(false); // no ESM
  });
});
