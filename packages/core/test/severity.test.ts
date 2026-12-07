import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/loader";
import { evaluatePackage } from "../src/severity/engine";
import type { PackageChange, UsageSite } from "../src/types";

const cfg = (o: object = {}) => parseConfig(o);
const change = (o: Partial<PackageChange>): PackageChange => ({
  name: "pkg", from: "1.0.0", to: "2.0.0", bump: "major", direct: true, dependencyType: "prod",
  introducedBy: [], advisoriesFixed: [], isComponentLibrary: false, isCritical: false, ...o,
});
const use = (n = 2): UsageSite[] => Array.from({ length: n }, (_, i) => ({ package: "pkg", symbol: "*", file: `src/f${i}.ts`, line: 1, column: 1, kind: "import" }));

describe("severity rules", () => {
  const cases: [string, Partial<PackageChange>, number, string, string][] = [
    ["removed but imported", { bump: "removed", to: undefined }, 1, "package-removed-still-imported", "critical"],
    ["critical major", { isCritical: true }, 1, "critical-package-major", "high"],
    ["major used", {}, 2, "major-used-no-api-diff", "medium"],
    ["component lib minor", { bump: "minor", isComponentLibrary: true }, 1, "component-lib-minor-used", "medium"],
    ["minor used", { bump: "minor" }, 1, "minor-patch-used", "low"],
    ["patch used", { bump: "patch" }, 1, "minor-patch-used", "low"],
    ["no usage", { bump: "minor" }, 0, "no-usage-found", "info"],
    ["transitive minor", { bump: "minor", direct: false, dependencyType: undefined }, 0, "transitive-only", "info"],
    ["transitive major", { direct: false, dependencyType: undefined }, 0, "transitive-only", "low"],
    ["dev tool", { dependencyType: "dev", name: "eslint" }, 3, "dev-only", "info"],
    ["dev bundler major", { dependencyType: "dev", name: "vite" }, 0, "dev-only", "medium"],
    ["replaced", { bump: "replaced" }, 0, "replaced", "medium"],
  ];
  it.each(cases)("%s", (_n, c, uses, rule, sev) => {
    const f = evaluatePackage(change(c), use(uses), { config: cfg() })[0]!;
    expect([f.rule, f.severity]).toEqual([rule, sev]);
    expect(f.evidence.length).toBeGreaterThan(0);
  });

  it("ignore forces info; overrides raise minimum", () => {
    expect(evaluatePackage(change({ name: "@types/node" }), use(1), { config: cfg({ ignore: ["@types/*"] }) })[0]!.severity).toBe("info");
    expect(evaluatePackage(change({ bump: "patch" }), use(1), { config: cfg({ severityOverrides: [{ package: "pkg", minimum: "medium" }] }) })[0]!.severity).toBe("medium");
  });
  it("ids are stable", () => {
    expect(evaluatePackage(change({}), use(1), { config: cfg() })[0]!.id).toBe(evaluatePackage(change({}), use(3), { config: cfg() })[0]!.id);
  });
});
