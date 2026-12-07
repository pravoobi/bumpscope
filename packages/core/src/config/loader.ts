import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";
import { ConfigSchema, type Config, type ConfigInput } from "./schema";
import { ConfigError } from "../util";

export function defineConfig(config: ConfigInput): ConfigInput {
  return config;
}

/**
 * `import { defineConfig } from "bumpscope"` must work even when the tool runs via npx and is not
 * installed in the project, so that specifier is aliased to a tiny shim.
 */
function defineConfigShim(): string {
  const dir = path.join(os.tmpdir(), "bumpscope-shim");
  const file = path.join(dir, "index.mjs");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, "export const defineConfig = (c) => c;\nexport default { defineConfig };\n");
  }
  return file;
}

const CANDIDATES = ["bumpscope.config.ts", "bumpscope.config.mjs", "bumpscope.config.js", "bumpscope.config.json"];

export function findConfigFile(cwd: string): string | undefined {
  return CANDIDATES.map((c) => path.join(cwd, c)).find((p) => existsSync(p));
}

export function parseConfig(raw: unknown, source = "config"): Config {
  const res = ConfigSchema.safeParse(raw ?? {});
  if (!res.success) {
    const msg = res.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new ConfigError(`Invalid ${source}:\n${msg}`);
  }
  return res.data;
}

export async function loadConfig(cwd: string, explicit?: string): Promise<{ config: Config; file?: string }> {
  const file = explicit ? path.resolve(cwd, explicit) : findConfigFile(cwd);
  if (explicit && !existsSync(file!)) throw new ConfigError(`Config file not found: ${explicit}`);
  if (!file) return { config: parseConfig({}) };
  let raw: unknown;
  try {
    if (file.endsWith(".json")) raw = JSON.parse(readFileSync(file, "utf8"));
    else {
      const jiti = createJiti(import.meta.url, { interopDefault: true, alias: { bumpscope: defineConfigShim() } });
      raw = await jiti.import(file, { default: true });
    }
  } catch (e) {
    throw new ConfigError(`Failed to load ${file}: ${(e as Error).message}`);
  }
  return { config: parseConfig(raw, path.basename(file)), file };
}
