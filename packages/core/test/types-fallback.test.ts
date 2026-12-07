import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildIntel, typesPackageName, type PackageChange, type PackageSource } from "../src";

let root: string;
const pkg = (name: string, version: string, files: Record<string, string>, extra: object = {}) => {
  const d = path.join(root, `${name.replace("/", "+")}@${version}`);
  mkdirSync(d, { recursive: true });
  writeFileSync(path.join(d, "package.json"), JSON.stringify({ name, version, ...extra }));
  for (const [f, t] of Object.entries(files)) writeFileSync(path.join(d, f), t);
  return d;
};
const dirs = new Map<string, string>();
const fetched: string[] = [];
const resolved: string[] = [];
const source: PackageSource = {
  fetch: async (n, v) => { fetched.push(`${n}@${v}`); return dirs.get(`${n}@${v}`); },
  resolve: async (n, r) => { resolved.push(`${n}@${r}`); return n === "@types/leftpad" ? ({ "~1.2.0": "1.2.7", "~2.0.0": "2.0.1" } as Record<string, string>)[r] : undefined; },
};
const change = (name: string, from: string, to: string): PackageChange => ({ name, from, to, bump: "major", direct: true, introducedBy: [], advisoriesFixed: [], isComponentLibrary: false, isCritical: false });
const deps = (typesFor?: (n: string) => { from?: string; to?: string } | undefined) => ({ source, projectRoot: root, typesFor });

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "bumpscope-types-"));
  // `leftpad` ships JS only; DefinitelyTyped has the types.
  dirs.set("leftpad@1.2.0", pkg("leftpad", "1.2.0", {}, { main: "index.js" }));
  dirs.set("leftpad@2.0.0", pkg("leftpad", "2.0.0", {}, { main: "index.js" }));
  dirs.set("@types/leftpad@1.2.7", pkg("@types/leftpad", "1.2.7", { "index.d.ts": "export function pad(s: string, n: number): string;\nexport function legacy(): void;\n" }, { types: "index.d.ts" }));
  dirs.set("@types/leftpad@2.0.1", pkg("@types/leftpad", "2.0.1", { "index.d.ts": "export function pad(s: string, n: number, ch: string): string;\n" }, { types: "index.d.ts" }));
  // scoped package, and a stub @types without declarations
  dirs.set("@acme/x@1.0.0", pkg("@acme/x", "1.0.0", {}));
  dirs.set("@acme/x@2.0.0", pkg("@acme/x", "2.0.0", {}));
  dirs.set("@types/acme__x@1.0.0", pkg("@types/acme__x", "1.0.0", { "index.d.ts": "export const a: number;\n" }));
  dirs.set("@types/acme__x@2.0.0", pkg("@types/acme__x", "2.0.0", { "index.d.ts": "export {};\n" }));
  dirs.set("stub@1.0.0", pkg("stub", "1.0.0", {}));
  dirs.set("stub@2.0.0", pkg("stub", "2.0.0", {}));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("@types fallback", () => {
  it("names scoped type packages the DefinitelyTyped way", () => {
    expect(typesPackageName("lodash")).toBe("@types/lodash");
    expect(typesPackageName("@acme/x")).toBe("@types/acme__x");
  });

  it("diffs the API from @types, resolved by major.minor, under the real package name", async () => {
    const r = await buildIntel(change("leftpad", "1.2.0", "2.0.0"), deps(() => undefined));
    expect(resolved).toEqual(expect.arrayContaining(["@types/leftpad@~1.2.0", "@types/leftpad@~2.0.0"]));
    expect(r.intel.typesFrom).toEqual({ name: "@types/leftpad", from: "1.2.7", to: "2.0.1" });
    expect(r.intel.api.map((a) => a.symbol)).toEqual(["legacy", "pad"]);
  });

  it("prefers the @types versions the project already has", async () => {
    fetched.length = 0;
    const r = await buildIntel(change("leftpad", "1.2.0", "2.0.0"), deps((n) => (n === "leftpad" ? { from: "1.2.7", to: "2.0.1" } : undefined)));
    expect(fetched).toEqual(expect.arrayContaining(["@types/leftpad@1.2.7", "@types/leftpad@2.0.1"]));
    expect(r.intel.typesAvailable).toBe(true);
    expect(r.intel.typesFrom).toEqual({ name: "@types/leftpad", from: "1.2.7", to: "2.0.1" });
    expect(r.intel.api.map((a) => [a.package, a.entry, a.symbol, a.kind])).toEqual([
      ["leftpad", "leftpad", "legacy", "removed"],
      ["leftpad", "leftpad", "pad", "signature-changed"],
    ]);
    expect(r.notes.join(" ")).toMatch(/ships no types of its own.*@types\/leftpad/);
  });

  it("handles scoped packages", async () => {
    const r = await buildIntel(change("@acme/x", "1.0.0", "2.0.0"), deps((n) => (n === "@acme/x" ? { from: "1.0.0", to: "2.0.0" } : undefined)));
    expect(r.intel.api).toEqual([expect.objectContaining({ package: "@acme/x", entry: "@acme/x", symbol: "a", kind: "removed" })]);
  });

  it("stays unavailable (explicit unknown) when there is no @types package", async () => {
    const r = await buildIntel(change("stub", "1.0.0", "2.0.0"), deps());
    expect(r.intel.typesAvailable).toBe(false);
    expect(r.intel.typesFrom).toBeUndefined();
  });
});
