import ts from "typescript";
import type { UsageSite } from "../types";

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;
const SKIP_DIR = /(?:^|\/)(?:node_modules|dist|build|coverage|\.next|\.bumpscope|\.git)\//;
export const MAX_FILE_BYTES = 1_000_000;

export const isSourceFile = (f: string) => SOURCE_EXT.test(f) && !SKIP_DIR.test(f);

/** `@scope/pkg/deep` → `@scope/pkg`; relative, absolute, `node:` and alias-looking specifiers → undefined. */
export function packageOfSpecifier(spec: string): string | undefined {
  if (!spec || spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || /^[a-z]+:/i.test(spec)) return undefined;
  const parts = spec.split("/");
  if (spec.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : undefined;
  return parts[0];
}

export interface UsageScan {
  usages: Map<string, UsageSite[]>;
  filesScanned: number;
}

/**
 * Import-level scan (no type information): every static import, re-export, require() and
 * literal dynamic import of the given package names. Symbol-level and JSX-level
 * scanning is the FrameworkAdapter's job; this is the fallback and also covers
 * require()/import() sites and files the adapter does not parse.
 */
export function scanImports(files: Map<string, string>, packages: Set<string>): UsageScan {
  const usages = new Map<string, UsageSite[]>();
  const result: UsageScan = { usages, filesScanned: 0 };
  if (!packages.size) return result;

  for (const [file, text] of [...files].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!text || text.length > MAX_FILE_BYTES) continue;
    result.filesScanned++;
    let mentions = false;
    for (const p of packages) if (text.includes(p)) { mentions = true; break; }
    if (!mentions) continue;

    const info = ts.preProcessFile(text, true, true);
    for (const imp of info.importedFiles) {
      const pkg = packageOfSpecifier(imp.fileName);
      if (!pkg || !packages.has(pkg)) continue;
      const lc = lineCol(text, imp.pos);
      const before = text.slice(Math.max(0, imp.pos - 40), imp.pos);
      const kind = /import\s*\(\s*["'`]?$/.test(before) ? "dynamic-import" : "import";
      const site: UsageSite = { package: pkg, symbol: "*", entry: imp.fileName, file: file.replace(/\\/g, "/"), line: lc.line, column: lc.column, kind };
      (usages.get(pkg) ?? usages.set(pkg, []).get(pkg)!).push(site);
    }
  }
  for (const list of usages.values()) list.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  return result;
}

function lineCol(text: string, pos: number): { line: number; column: number } {
  let line = 1, last = -1;
  for (let i = text.indexOf("\n"); i !== -1 && i < pos; i = text.indexOf("\n", i + 1)) { line++; last = i; }
  return { line, column: pos - last };
}
