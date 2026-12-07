import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeApi, diffApi } from "../src";

let dir: string;
let n = 0;
const surface = (dts: string) => {
  const file = path.join(dir, `s${n++}.d.ts`);
  writeFileSync(file, dts);
  return describeApi([{ entry: "lib", file }]);
};
const diff = (before: string, after: string) => diffApi("lib", surface(before), surface(after));
beforeAll(() => { dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-ov-")); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const A = "export declare function f(a: string): void;";
const B = "export declare function f(a: number, b: number): void;";

describe("overload comparison", () => {
  it("does not report added overloads", () => expect(diff(A, `${A}\n${B}`)).toEqual([]));
  it("reports removed overloads as a weaker finding", () => {
    const [c, ...rest] = diff(`${A}\n${B}`, A);
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ symbol: "f", kind: "overload-removed" });
    expect(c!.detail).toMatch(/1 of 2 overload\(s\) removed/);
  });
  it("still reports a replaced or modified overload as a signature change", () => {
    expect(diff(A, "export declare function f(a: boolean): void;")[0]).toMatchObject({ kind: "signature-changed" });
    expect(diff(`${A}\n${B}`, `${A}\nexport declare function f(a: number): void;`)[0]).toMatchObject({ kind: "signature-changed" });
  });
});
