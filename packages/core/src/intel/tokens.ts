import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TokenChange } from "../types";

/** CSS custom property name (with leading `--`) → value. */
export type TokenMap = Map<string, string>;

const CSS_PROP = /(--[\w-]+)\s*:\s*([^;}]+?)\s*(?:;|(?=\}))/g;

/** `--x: value;` declarations anywhere in a stylesheet (comments stripped). Later declarations win. */
export function parseCssTokens(css: string): TokenMap {
  const out: TokenMap = new Map();
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of clean.matchAll(CSS_PROP)) out.set(m[1]!, m[2]!.replace(/\s+/g, " ").trim());
  return out;
}

/**
 * Token JSON: nested objects flattened to dotted names, mapped to the CSS variable they would produce
 * (`color.primary` → `--color-primary`). Leaves are strings/numbers, or `{ value }` / `{ $value }` (Style Dictionary, DTCG).
 */
export function parseJsonTokens(json: string): TokenMap {
  const out: TokenMap = new Map();
  let root: unknown;
  try { root = JSON.parse(json); } catch { return out; }
  const walk = (node: unknown, trail: string[]) => {
    if (node === null || typeof node !== "object") {
      if (trail.length && (typeof node === "string" || typeof node === "number")) out.set(`--${trail.join("-")}`, String(node));
      return;
    }
    const obj = node as Record<string, unknown>;
    const leaf = "$value" in obj ? obj.$value : "value" in obj && typeof obj.value !== "object" ? obj.value : undefined;
    if (leaf !== undefined) { out.set(`--${trail.join("-")}`, typeof leaf === "object" ? JSON.stringify(leaf) : String(leaf)); return; }
    for (const [k, v] of Object.entries(obj)) if (!k.startsWith("$")) walk(v, [...trail, k]);
  };
  walk(root, []);
  return out;
}

/** Read the configured token files from an extracted package. Missing files are skipped. */
export function readTokens(pkgDir: string, files: string[]): TokenMap {
  const out: TokenMap = new Map();
  for (const f of files) {
    const p = path.join(pkgDir, f);
    if (!existsSync(p)) continue;
    const text = readFileSync(p, "utf8");
    for (const [k, v] of /\.json$/i.test(f) ? parseJsonTokens(text) : parseCssTokens(text)) out.set(k, v);
  }
  return out;
}

export function diffTokens(before: TokenMap, after: TokenMap): TokenChange[] {
  const out: TokenChange[] = [];
  for (const [token, b] of before) {
    const a = after.get(token);
    if (a === undefined) out.push({ token, kind: "removed", before: b });
    else if (a !== b) out.push({ token, kind: "value-changed", before: b, after: a });
  }
  for (const [token, a] of after) if (!before.has(token)) out.push({ token, kind: "added", after: a });
  return out.sort((x, y) => x.token.localeCompare(y.token));
}

const VAR_REF = /var\(\s*(--[\w-]+)/g;

/** Where the app reads design tokens: `var(--x)` in stylesheets and in source (CSS-in-JS, inline styles). */
export function scanTokenRefs(files: Map<string, string>, tokens: Set<string>): { token: string; file: string; line: number; column: number }[] {
  const out: { token: string; file: string; line: number; column: number }[] = [];
  if (!tokens.size) return out;
  for (const [file, text] of [...files].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!text.includes("var(")) continue;
    for (const m of text.matchAll(VAR_REF)) {
      if (!tokens.has(m[1]!)) continue;
      const before = text.slice(0, m.index);
      const line = before.split("\n").length;
      out.push({ token: m[1]!, file, line, column: m.index! - before.lastIndexOf("\n") });
    }
  }
  return out;
}
