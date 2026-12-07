import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parseConfig } from "../src";

describe("config", () => {
  it("applies defaults", () => {
    const c = parseConfig({});
    expect(c.perf.budgets.totalGzipDeltaKb).toBe(25);
    expect(c.llm.enabled).toBe(false);
    expect(c.criticalPackages).toContain("react");
  });
  it("rejects invalid config with a readable message", () => {
    expect(() => parseConfig({ routes: [{ kind: "nope" }] })).toThrow(ConfigError);
    expect(() => parseConfig({ severityOverrides: [{ package: "x", minimum: "bad" }] })).toThrow(/severityOverrides/);
  });
  it("loads a TS config that imports defineConfig from 'bumpscope' without it being installed", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-cfg-"));
    try {
      writeFileSync(path.join(dir, "bumpscope.config.ts"), `import { defineConfig } from "bumpscope";\nexport default defineConfig({ ignore: ["x*"] });\n`);
      const { config, file } = await loadConfig(dir);
      expect(config.ignore).toEqual(["x*"]);
      expect(file).toMatch(/bumpscope\.config\.ts$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
