import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeApi, diffApi, dottedKeys, type ObjNode } from "../src";

let dir: string;
const surface = (name: string, dts: string) => {
  const file = path.join(dir, `${name}.d.ts`);
  writeFileSync(file, dts);
  return describeApi([{ entry: "lib", file }]);
};
const diff = (before: string, after: string) => {
  const key = Math.random().toString(36).slice(2);
  return diffApi("lib", surface(`b${key}`, before), surface(`a${key}`, after)).filter((c) => c.options);
};

beforeAll(() => { dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-opt-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("options-object diff", () => {
  it("finds removed, newly required and retyped options across overloads", () => {
    const [c] = diff(
      `export declare function useThing(key: string, opts?: { cacheTime?: number; retry?: boolean; mode?: string }): void;
       export declare function useThing(opts: { cacheTime?: number; retry?: boolean; mode?: string }): void;`,
      `export declare function useThing(opts: { retry?: number; mode?: "a" | "b"; queryKey: string[] }): void;`,
    );
    expect(c).toMatchObject({ symbol: "useThing", options: true, kind: "signature-changed" });
    expect(c!.props).toEqual({ removed: ["cacheTime"], madeRequired: ["queryKey"], typeChanged: ["mode", "retry"] });
  });

  it("follows nested objects (constructor config) and reports the parent when it disappears", () => {
    const out = diff(
      `export declare class Client { constructor(cfg?: { defaults?: { queries?: { cacheTime?: number; retry?: number } }; legacy?: { a?: 1; b?: 2 } }); }`,
      `export declare class Client { constructor(cfg?: { defaults?: { queries?: { retry?: number } } }); }`,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.props!.removed).toEqual(["defaults.queries.cacheTime", "legacy"]); // legacy.a / legacy.b are implied
  });

  it("does not treat arrays, class instances, service-like interfaces or lib types as options", () => {
    const base = `declare class Svc { x: number; run(): void }
      interface Bus { a(): void; b(): void; c(): void; d(): void; name: string }`;
    const out = diff(
      `${base} export declare function f(a: string[], s: Svc, b: Bus, d: Date, p: Promise<void>, o?: { keep?: boolean; gone?: boolean }): void;`,
      `${base.replace("x: number", "y: number").replace("name: string", "other: string")} export declare function f(a: string[], s: Svc, b: Bus, d: Date, p: Promise<void>, o?: { keep?: boolean }): void;`,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.props!.removed).toEqual(["gone"]); // nothing from Svc / Bus / Date / array
    expect(out[0]!.props!.madeRequired).toEqual([]);
  });

  it("ignores private and underscore members", () => {
    expect(diff(`export declare function f(o: { _internal?: 1; ok?: 1 }): void;`, `export declare function f(o: { ok?: 1 }): void;`)).toEqual([]);
  });

  it("reports nothing when options are unchanged", () => {
    const d = `export declare function f(o?: { a?: number }): void;`;
    expect(diff(d, d)).toEqual([]);
  });
});

describe("dottedKeys", () => {
  const lit = (o: Record<string, unknown> | "unknown"): ObjNode => ({
    entries: () => o === "unknown" ? "unknown" : Object.entries(o).map(([key, v]) => ({ key, value: v && typeof v === "object" ? lit(v as Record<string, unknown>) : undefined })),
  });
  it("flattens nested literals and flags spreads", () => {
    expect([...dottedKeys(lit({ a: { b: { c: 1 } }, d: 1 })).keys].sort()).toEqual(["a", "a.b", "a.b.c", "d"]);
    expect(dottedKeys(lit({ "*": 1, a: 1 })).spread).toBe(true);
    expect(dottedKeys(lit("unknown")).spread).toBe(true);
  });
});
