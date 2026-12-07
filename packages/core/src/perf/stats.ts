import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

/** One emitted JS/CSS unit, independent of the bundler. */
export interface BuildChunk {
  id: string;
  /** Emitted files (JS/CSS) that make up this chunk. */
  files: string[];
  raw: number;
  /** Gzip size; undefined when the emitted files could not be read. */
  gzip?: number;
  /** Source modules in the chunk (project-relative, forward slashes). May be partial (Vite manifests list entry sources only). */
  modules: string[];
  /** Loaded with the initial page (entry or its static imports). */
  initial: boolean;
  /** Chunk ids loaded together with this one, statically. */
  staticImports: string[];
}

export interface PackageCopy {
  /** Distinguishes copies: `name@version`, or the node_modules path when the version is unknown. */
  key: string;
  label: string;
}

export interface BuildStats {
  format: "webpack" | "vite" | "esbuild";
  chunks: BuildChunk[];
  /** package name → copies bundled. */
  packages: Map<string, Map<string, PackageCopy>>;
  /** package name → bytes contributed (only when the stats list module sizes). */
  packageBytes: Map<string, number>;
  notes: string[];
}

export interface ParseContext {
  /** Directories where emitted files may be found (to compute gzip sizes). */
  searchDirs: string[];
  /** Root of the built tree, used to read versions of bundled packages. */
  treeRoot: string;
}

export const norm = (p: string) => p.replace(/\\/g, "/");

/** `./src/a.tsx?x`, `webpack://app/./src/a.tsx`, `loader!./src/a.css` → `src/a.css` */
export function normModule(name: string): string {
  let n = norm(name);
  n = n.slice(n.lastIndexOf("!") + 1).replace(/\?.*$/, "").replace(/^webpack:\/\/[^/]*\//, "").replace(/^(\.\/)+/, "");
  return n;
}

/** Package a bundled module belongs to, from its node_modules path. */
export function packageOfModulePath(modulePath: string, treeRoot?: string): { name: string; copy: PackageCopy } | undefined {
  const p = norm(modulePath);
  const marker = "node_modules/";
  const at = p.lastIndexOf(marker);
  if (at < 0) return undefined;
  const parts = p.slice(at + marker.length).split("/");
  const name = parts[0]!.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]!;
  if (!name || name.startsWith(".")) return undefined;
  const prefix = p.slice(0, at + marker.length) + name;
  const pnpm = /\.pnpm\/((?:@[^/]+\+)?[^/@]+)@([^/_]+)/.exec(p);
  let version = pnpm && pnpm[1]!.replace("+", "/") === name ? pnpm[2] : undefined;
  if (!version && treeRoot) {
    try { version = (JSON.parse(readFileSync(path.join(treeRoot, prefix, "package.json"), "utf8")) as { version?: string }).version; } catch { /* unknown */ }
  }
  return { name, copy: version ? { key: `${name}@${version}`, label: version } : { key: prefix, label: prefix } };
}

function addPackage(stats: BuildStats, modulePath: string, bytes: number | undefined, ctx: ParseContext) {
  const hit = packageOfModulePath(modulePath, ctx.treeRoot);
  if (!hit) return;
  const copies = stats.packages.get(hit.name) ?? stats.packages.set(hit.name, new Map()).get(hit.name)!;
  copies.set(hit.copy.key, hit.copy);
  if (bytes) stats.packageBytes.set(hit.name, (stats.packageBytes.get(hit.name) ?? 0) + bytes);
}

/** Read emitted files and compute raw+gzip size. Returns undefined when none is found. */
function measure(files: string[], ctx: ParseContext): { raw: number; gzip: number } | undefined {
  let raw = 0, gzip = 0, found = false;
  for (const f of files) {
    for (const dir of ctx.searchDirs) {
      const p = path.join(dir, f);
      if (!existsSync(p)) continue;
      const buf = readFileSync(p);
      raw += buf.length;
      gzip += gzipSync(buf, { level: 9 }).length;
      found = true;
      break;
    }
  }
  return found ? { raw, gzip } : undefined;
}

const EMITTED = /\.(?:[cm]?js|css)$/;
const emptyStats = (format: BuildStats["format"]): BuildStats => ({ format, chunks: [], packages: new Map(), packageBytes: new Map(), notes: [] });

// ---------- webpack / rspack (`--json`) ----------

interface WpModule { name?: string; size?: number; modules?: WpModule[] }
interface WpChunk { id?: string | number; files?: string[]; initial?: boolean; entry?: boolean; modules?: WpModule[]; siblings?: (string | number)[] }
interface WpStats { chunks?: WpChunk[]; assets?: { name: string; size: number }[] }

export function parseWebpack(json: WpStats, ctx: ParseContext): BuildStats {
  const out = emptyStats("webpack");
  const assetSize = new Map((json.assets ?? []).map((a) => [a.name, a.size]));
  for (const c of json.chunks ?? []) {
    const files = (c.files ?? []).filter((f) => EMITTED.test(f));
    if (!files.length) continue;
    const modules: string[] = [];
    const walk = (m: WpModule) => {
      if (m.modules?.length) { for (const x of m.modules) walk(x); return; }
      if (!m.name) return;
      const n = normModule(m.name.replace(/ \+ \d+ modules?$/, ""));
      modules.push(n);
      addPackage(out, n, m.size, ctx);
    };
    for (const m of c.modules ?? []) walk(m);
    const m = measure(files, ctx);
    const declared = files.reduce((s, f) => s + (assetSize.get(f) ?? 0), 0);
    out.chunks.push({
      id: String(c.id ?? files[0]),
      files,
      raw: m?.raw ?? declared,
      gzip: m?.gzip,
      modules: [...new Set(modules)],
      initial: !!(c.initial || c.entry),
      staticImports: (c.siblings ?? []).map(String),
    });
  }
  if (!out.chunks.some((c) => c.modules.length)) out.notes.push("webpack stats list no modules per chunk; run `webpack --json` (not a trimmed preset) so routes can be mapped to chunks.");
  return out;
}

// ---------- vite / rollup (`build.manifest`) ----------

interface ViteEntry { file: string; src?: string; isEntry?: boolean; isDynamicEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[] }

export function parseViteManifest(json: Record<string, ViteEntry>, ctx: ParseContext): BuildStats {
  const out = emptyStats("vite");
  const byKey = new Map(Object.entries(json));
  const initial = new Set<string>();
  const markInitial = (key: string) => {
    if (initial.has(key)) return;
    initial.add(key);
    for (const k of byKey.get(key)?.imports ?? []) markInitial(k);
  };
  for (const [k, e] of byKey) if (e.isEntry) markInitial(k);
  for (const [key, e] of byKey) {
    if (!e.file || !EMITTED.test(e.file)) continue;
    const files = [e.file, ...(e.css ?? [])];
    const m = measure(files, ctx);
    const src = e.src ?? (key.startsWith("_") ? undefined : key);
    out.chunks.push({
      id: key,
      files,
      raw: m?.raw ?? 0,
      gzip: m?.gzip,
      modules: src ? [norm(src)] : [],
      initial: initial.has(key),
      staticImports: e.imports ?? [],
    });
  }
  out.notes.push("Vite manifests do not list modules: only lazy-loaded route files can be mapped to chunks, and duplicate packages / package-level size movers are not available.");
  return out;
}

// ---------- esbuild metafile ----------

interface EsMeta {
  inputs?: Record<string, unknown>;
  outputs: Record<string, { bytes: number; entryPoint?: string; cssBundle?: string; imports?: { path: string; kind: string }[]; inputs?: Record<string, { bytesInOutput: number }> }>;
}

export function parseEsbuildMetafile(json: EsMeta, ctx: ParseContext): BuildStats {
  const out = emptyStats("esbuild");
  const entries = Object.entries(json.outputs).filter(([p]) => !p.endsWith(".map"));
  const cssBundles = new Set(entries.map(([, o]) => o.cssBundle).filter((x): x is string => !!x));
  const dynamicTargets = new Set(entries.flatMap(([, o]) => (o.imports ?? []).filter((i) => i.kind === "dynamic-import").map((i) => i.path)));
  const staticTargets = new Set(entries.flatMap(([, o]) => (o.imports ?? []).filter((i) => i.kind === "import-statement").map((i) => i.path)));
  const entryIds = new Set(entries.filter(([p, o]) => (o.entryPoint && !dynamicTargets.has(p)) || (!o.entryPoint && !staticTargets.has(p) && !dynamicTargets.has(p) && EMITTED.test(p))).map(([p]) => p));
  const initial = new Set<string>();
  const markInitial = (id: string) => {
    if (initial.has(id)) return;
    initial.add(id);
    for (const i of json.outputs[id]?.imports ?? []) if (i.kind === "import-statement") markInitial(i.path);
  };
  for (const id of entryIds) markInitial(id);

  for (const [id, o] of entries) {
    if (!EMITTED.test(id) || cssBundles.has(id)) continue;
    const files = [id, ...(o.cssBundle ? [o.cssBundle] : [])];
    const m = measure(files.map(norm), ctx);
    const modules = Object.keys(o.inputs ?? {}).map(normModule);
    for (const [input, v] of Object.entries(o.inputs ?? {})) addPackage(out, normModule(input), v.bytesInOutput, ctx);
    out.chunks.push({
      id,
      files,
      raw: m?.raw ?? o.bytes + (o.cssBundle ? json.outputs[o.cssBundle]?.bytes ?? 0 : 0),
      gzip: m?.gzip,
      modules,
      initial: initial.has(id),
      staticImports: (o.imports ?? []).filter((i) => i.kind === "import-statement").map((i) => i.path),
    });
  }
  return out;
}

/** Detect the stats format from its content and parse it. */
export function parseStats(json: unknown, ctx: ParseContext): BuildStats | undefined {
  if (!json || typeof json !== "object") return undefined;
  const o = json as Record<string, unknown>;
  if (o.outputs && typeof o.outputs === "object" && "inputs" in o) return parseEsbuildMetafile(o as unknown as EsMeta, ctx);
  if (Array.isArray(o.chunks) || Array.isArray(o.assets)) return parseWebpack(o as WpStats, ctx);
  const values = Object.values(o);
  if (values.length && values.every((v) => v && typeof v === "object" && typeof (v as { file?: unknown }).file === "string")) return parseViteManifest(o as Record<string, ViteEntry>, ctx);
  return undefined;
}

/** Candidate stats files, most specific first (relative to the project root). */
export const STATS_CANDIDATES = [
  "stats.json", "webpack-stats.json", "dist/stats.json", "build/stats.json", "dist/webpack-stats.json",
  "dist/.vite/manifest.json", "dist/manifest.json", "build/.vite/manifest.json", "build/manifest.json",
  "meta.json", "metafile.json", "dist/meta.json", "dist/metafile.json", "build/meta.json",
];

/** Sizes basis shared by both sides: gzip only when every chunk of both has it. */
export function sizeBasis(...sides: BuildStats[]): "gzip" | "raw" {
  return sides.every((s) => s.chunks.every((c) => c.gzip !== undefined)) ? "gzip" : "raw";
}
export const chunkSize = (c: BuildChunk, basis: "gzip" | "raw") => (basis === "gzip" ? c.gzip ?? c.raw : c.raw);
