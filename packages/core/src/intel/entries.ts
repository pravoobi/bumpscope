import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export interface Entry {
  /** e.g. "@acme/ui" or "@acme/ui/button" */
  entry: string;
  /** absolute path to the .d.ts file */
  file: string;
}

type Json = Record<string, unknown>;

const DTS = /\.d\.[cm]?ts$/;
const JS_TO_DTS: [RegExp, string][] = [
  [/\.mjs$/, ".d.mts"],
  [/\.cjs$/, ".d.cts"],
  [/\.[jt]sx?$/, ".d.ts"],
];

function toDts(dir: string, rel: string): string | undefined {
  const abs = path.join(dir, rel);
  if (DTS.test(rel)) return existsSync(abs) ? abs : undefined;
  for (const [re, ext] of JS_TO_DTS) {
    if (re.test(rel)) {
      for (const cand of [abs.replace(re, ext), abs.replace(re, ".d.ts")]) if (existsSync(cand)) return cand;
    }
  }
  for (const cand of [`${abs}.d.ts`, path.join(abs, "index.d.ts")]) if (existsSync(cand)) return cand;
  return undefined;
}

/** Pick a concrete target out of a (possibly conditional) exports value, preferring types. */
function pickTarget(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(pickTarget);
  if (value && typeof value === "object") {
    const obj = value as Json;
    const out: string[] = [];
    for (const cond of ["types", "import", "module", "default", "require", "node", "browser"]) if (cond in obj) out.push(...pickTarget(obj[cond]));
    return out;
  }
  return [];
}

export interface EntryResolution {
  entries: Entry[];
  /** Subpath patterns (`./*`) that cannot be enumerated. */
  skippedPatterns: string[];
}

/**
 * Resolve every public entry point of an extracted package to a .d.ts file.
 * `used` are module specifiers the app imports (`pkg/sub`); a wildcard export pattern cannot be enumerated, but it can be
 * expanded for exactly the subpaths that are used.
 */
export function resolveEntries(dir: string, pkg: Json, used: string[] = []): EntryResolution {
  const name = String(pkg.name ?? "");
  const entries: Entry[] = [];
  const skippedPatterns: string[] = [];
  const seen = new Set<string>();
  const add = (sub: string, file: string | undefined) => {
    if (!file) return;
    const entry = sub === "." ? name : `${name}/${sub.replace(/^\.\//, "")}`;
    if (seen.has(entry)) return;
    seen.add(entry);
    entries.push({ entry, file });
  };

  const exp = pkg.exports;
  if (exp !== undefined && exp !== null) {
    const map: Json = typeof exp === "object" && !Array.isArray(exp) && Object.keys(exp as Json).some((k) => k.startsWith(".")) ? (exp as Json) : { ".": exp };
    for (const [sub, value] of Object.entries(map)) {
      if (!sub.startsWith(".")) continue;
      if (sub.includes("*")) {
        const [prefix, suffix] = [sub.slice(0, sub.indexOf("*")), sub.slice(sub.indexOf("*") + 1)];
        let matched = false;
        for (const spec of used) {
          if (!spec.startsWith(`${name}/`)) continue;
          const want = `./${spec.slice(name.length + 1)}`;
          if (!want.startsWith(prefix) || !want.endsWith(suffix) || want.length < prefix.length + suffix.length + 1) continue;
          const star = want.slice(prefix.length, want.length - suffix.length);
          const file = pickTarget(value).map((t) => toDts(dir, t.split("*").join(star))).find(Boolean);
          if (file) { add(want, file); matched = true; }
        }
        if (!matched) skippedPatterns.push(sub);
        continue;
      }
      const file = pickTarget(value).map((t) => toDts(dir, t)).find(Boolean);
      add(sub, file);
    }
    // `exports` may point at JS only while "types" sits at the top level.
    if (!seen.has(name)) add(".", [pkg.types, pkg.typings].flatMap((t) => (typeof t === "string" ? [toDts(dir, t)] : []))[0]);
    return { entries, skippedPatterns };
  }

  for (const field of ["types", "typings", "main", "module"]) {
    const v = pkg[field];
    if (typeof v === "string") { add(".", toDts(dir, v)); if (seen.has(name)) break; }
  }
  if (!seen.has(name)) add(".", toDts(dir, "index.d.ts"));
  // Without `exports` every file is importable: resolve the subpaths the app uses (`pkg/sub.d.ts`, or a folder with its own package.json).
  for (const spec of used) {
    if (!spec.startsWith(`${name}/`)) continue;
    const sub = spec.slice(name.length + 1);
    if (!sub || sub.includes("..")) continue;
    let file: string | undefined;
    try {
      const inner = JSON.parse(readFileSync(path.join(dir, sub, "package.json"), "utf8")) as Json;
      file = [inner.types, inner.typings, inner.main].flatMap((t) => (typeof t === "string" ? [toDts(path.join(dir, sub), t)] : [])).find(Boolean);
    } catch { /* not a folder with a manifest */ }
    add(`./${sub}`, file ?? toDts(dir, sub));
  }
  return { entries, skippedPatterns };
}
