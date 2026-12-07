import { createHash } from "node:crypto";
import type { Severity } from "./types";

/** Report order: most severe first. `unknown` sorts last but is always listed. */
export const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info", "unknown"];

/** Higher = more severe. */
export function severityRank(s: Severity): number {
  return SEVERITY_ORDER.length - SEVERITY_ORDER.indexOf(s);
}
export function maxSeverity(a: Severity, b: Severity): Severity {
  return severityRank(a) >= severityRank(b) ? a : b;
}

export function stableId(...parts: string[]): string {
  return createHash("sha1").update(parts.join("\u0000")).digest("hex").slice(0, 12);
}

/** Minimal glob: `*` matches anything. Used for `ignore` and `criticalPackages` patterns. */
export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}
export function matchesAny(name: string, globs: string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(name));
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

export interface Logger {
  error(msg: string): void;
  warn(msg: string): void;
  info(msg: string): void;
  debug(msg: string): void;
}
export function createLogger(opts: { verbose?: boolean; json?: boolean; quiet?: boolean } = {}): Logger {
  const w = (level: string, msg: string) => {
    if (opts.quiet && level !== "error") return;
    process.stderr.write(opts.json ? JSON.stringify({ level, msg }) + "\n" : `${level === "info" ? "" : level + ": "}${msg}\n`);
  };
  return {
    error: (m) => w("error", m),
    warn: (m) => w("warn", m),
    info: (m) => w("info", m),
    debug: (m) => opts.verbose && w("debug", m),
  };
}
