import type { Finding, PackageIntel } from "../types";
import { stableId } from "../util";

const POLYFILLS = /^(?:core-js(?:-pure)?|regenerator-runtime|@babel\/polyfill|babel-polyfill|whatwg-fetch|es6-promise|promise-polyfill|object-assign|url-polyfill)$/;
const KB = 1024;

/**
 * Hints that need no build: packages whose published shape suggests a heavier or less tree-shakable bundle.
 * Low severity and low confidence; they point at where to look in the real bundle diff.
 */
export function staticPerfHints(intels: Iterable<PackageIntel>): Finding[] {
  const out: Finding[] = [];
  const hint = (i: PackageIntel, key: string, title: string, text: string) =>
    out.push({
      id: stableId(i.change.name, key, "", "perf-static-hint"),
      package: i.change.name, rule: "perf-static-hint", severity: "low", confidence: "low", title,
      affectedRoutes: [], affectedComponents: [], global: false,
      evidence: [{ type: "perf", ref: `perf:${i.change.name}:${key}`, text }],
    });

  for (const i of intels) {
    const c = i.change;
    if (c.dependencyType === "dev") continue;
    for (const m of i.manifest) {
      if (m.field === "sideEffects" && m.before === false && m.after !== false) hint(i, "sideEffects", `${c.name}: "sideEffects": false was removed; tree-shaking may weaken`, `sideEffects: false → ${JSON.stringify(m.after) ?? "∅"}`);
      if (m.field === "module" && m.before && !m.after) hint(i, "module", `${c.name}: the "module" (ESM) entry was removed`, `module: ${JSON.stringify(m.before)} → ∅`);
      if (m.field === "type" && m.before === "module" && m.after !== "module") hint(i, "type", `${c.name}: package type changed from ESM to ${JSON.stringify(m.after ?? "commonjs")}`, `type: "module" → ${JSON.stringify(m.after) ?? "∅"}`);
    }
    if (c.bump === "added" && POLYFILLS.test(c.name)) hint(i, "polyfill", `New polyfill dependency ${c.name}`, `${c.name} is a polyfill package and is now a ${c.dependencyType ?? "prod"} dependency`);
    // Size only matters when a bundler cannot drop what the app does not use. Tree-shakable packages (ESM + sideEffects) are judged by the real bundle diff.
    const u = i.code;
    if (u && !u.treeShakable && u.to >= 200 * KB && (u.from === undefined || (u.to > u.from * 1.5 && u.to - u.from >= 100 * KB))) {
      hint(i, "size", `${c.name} ships ${Math.round(u.to / KB)} KB of JavaScript${u.from !== undefined ? ` (was ${Math.round(u.from / KB)} KB)` : ""} and is not tree-shakable`, `${u.format.toUpperCase()} code: ${u.from !== undefined ? `${Math.round(u.from / KB)} KB → ` : ""}${Math.round(u.to / KB)} KB, no "sideEffects" declaration or no ESM build, so the whole module may land in the bundle`);
    }
  }
  return out;
}
