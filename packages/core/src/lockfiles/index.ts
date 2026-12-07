import { parseNpmLock } from "./npm";
import { parsePnpmLock } from "./pnpm";
import { parseYarnBerry, parseYarnClassic } from "./yarn";
import type { NormalizedLockfile } from "./types";

export * from "./types";
export { parsePnpmKey } from "./pnpm";

/** Lockfile names in detection priority order. */
export const LOCKFILE_NAMES = ["pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock"] as const;

export function parseLockfile(fileName: string, text: string): NormalizedLockfile {
  if (fileName === "pnpm-lock.yaml") return parsePnpmLock(text);
  if (fileName === "yarn.lock") return text.includes("__metadata:") ? parseYarnBerry(text) : parseYarnClassic(text);
  return parseNpmLock(text);
}
