import { readdirSync, statSync } from "node:fs";
import path from "node:path";

export type CodeFormat = "esm" | "cjs" | "umd";

export interface CodeSize {
  /** Bytes of the JavaScript a bundler would load for one module format. */
  bytes: number;
  format: CodeFormat;
  /** An ESM build exists and the package declares itself free of side effects, so unused exports can be dropped. */
  treeShakable: boolean;
}

const SKIP_DIR = /^(?:node_modules|__tests__|__mocks__|tests?|docs?|examples?|demo|coverage|\.github|types|typings)$/i;
const DECLARATION = /\.d\.[cm]?ts$/;
const JS = /\.(?:[cm]?js)$/;
const ESM_DIR = /(?:^|\/)(?:esm|es|es6|es2015|es2017|es2020|module|modern|fesm\d*|esm\d*)\//i;
const UMD = /(?:^|\/)(?:umd|iife|browser|bundles?)\/|\.(?:umd|iife|min)\.[cm]?js$/i;

const hasEsmField = (pkg: Record<string, unknown>): boolean => {
  if (pkg.type === "module" || typeof pkg.module === "string") return true;
  const exp = JSON.stringify(pkg.exports ?? "");
  return /"import"|"module"|\.mjs"/.test(exp);
};

/**
 * Size of the code a consumer's bundler loads: JavaScript only (no maps, declarations, docs or tests), counting a single
 * module format (ESM when the package ships one, else CommonJS, else UMD/minified bundles), because dual packages
 * contain every file twice and a bundler uses only one copy.
 */
export function codeSize(dir: string, pkg: Record<string, unknown>): CodeSize {
  const sums: Record<CodeFormat, number> = { esm: 0, cjs: 0, umd: 0 };
  const moduleType = pkg.type === "module";
  const walk = (d: string, rel: string) => {
    let entries: import("node:fs").Dirent[];
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIR.test(e.name)) walk(path.join(d, e.name), r); continue; }
      if (!e.isFile() || !JS.test(e.name) || DECLARATION.test(e.name)) continue;
      const size = statSync(path.join(d, e.name)).size;
      const format: CodeFormat = UMD.test(r) ? "umd" : e.name.endsWith(".mjs") || ESM_DIR.test(r) || (moduleType && !e.name.endsWith(".cjs")) ? "esm" : "cjs";
      sums[format] += size;
    }
  };
  walk(dir, "");
  const format: CodeFormat = sums.esm > 0 ? "esm" : sums.cjs > 0 ? "cjs" : "umd";
  const sideEffects = pkg.sideEffects;
  const sideEffectsFree = sideEffects === false || Array.isArray(sideEffects);
  return { bytes: sums[format], format, treeShakable: sums.esm > 0 && hasEsmField(pkg) && sideEffectsFree };
}
