import type { RouteRef } from "@bumpscope/core";

const SCRIPT = /\.[cm]?[jt]sx?$/;
const APP_PAGE = /^page\.[cm]?[jt]sx?$/;
/** Files rendered around every page of their directory subtree. */
const APP_WRAPPERS = /^(?:layout|template|loading|error|not-found)\.[cm]?[jt]sx?$/;
const PAGES_SPECIAL = /^_(?:app|document)\.[cm]?[jt]sx?$/;

export interface NextRoutes {
  routes: RouteRef[];
  /** Files rendered for every route (root layout, `_app`, `_document`). */
  globalFiles: string[];
  notes: string[];
}

/** One folder/file name → URL segment. `undefined` means "does not appear in the URL". */
function segment(name: string, notes: Set<string>): string | undefined {
  if (/^\(\.{1,3}\)/.test(name)) {
    notes.add("Intercepting routes ((.)x, (..)x, (...)x) are mapped like ordinary segments.");
    return name.replace(/^\(\.{1,3}\)/, "");
  }
  if (/^\(.*\)$/.test(name)) return undefined; // route group
  if (name.startsWith("@")) return undefined; // parallel route slot renders inside its parent
  if (/^\[\[\.\.\..+\]\]$/.test(name)) {
    notes.add("Optional catch-all segments are listed as `*`; the parent path is not listed separately.");
    return "*";
  }
  if (/^\[\.\.\..+\]$/.test(name)) return "*";
  const dyn = /^\[(.+)\]$/.exec(name);
  return dyn ? `:${dyn[1]}` : name;
}

const toPath = (segs: (string | undefined)[]) => "/" + segs.filter((s): s is string => !!s).join("/");
const norm = (d: string) => d.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
const baseName = (f: string) => f.slice(f.lastIndexOf("/") + 1);

/** App Router: `page.*` files are routes; layout/template/loading/error/not-found files above a page affect its subtree. */
export function nextAppRoutes(files: Map<string, string>, dirRaw: string): NextRoutes {
  const dir = norm(dirRaw);
  const prefix = dir ? dir + "/" : "";
  const notes = new Set<string>();
  const inDir = [...files.keys()].filter((f) => f.startsWith(prefix)).sort();
  const wrappersByDir = new Map<string, string[]>();
  for (const f of inDir) {
    if (!APP_WRAPPERS.test(baseName(f))) continue;
    const d = f.slice(0, f.lastIndexOf("/"));
    (wrappersByDir.get(d) ?? wrappersByDir.set(d, []).get(d)!).push(f);
  }
  const routes: RouteRef[] = [];
  for (const f of inDir) {
    if (!APP_PAGE.test(baseName(f))) continue;
    const pageDir = f.slice(0, f.lastIndexOf("/"));
    const rel = pageDir === dir ? [] : pageDir.slice(prefix.length).split("/");
    if (rel.some((s) => s.startsWith("_"))) continue; // private folder
    const route = toPath(rel.map((s) => segment(s, notes)));
    routes.push({ path: route, file: f, source: "filesystem" });
    // Wrappers from the app root down to the page's own directory.
    const chain = [dir, ...rel.map((_, i) => [dir, ...rel.slice(0, i + 1)].filter(Boolean).join("/"))];
    for (const d of chain) for (const w of wrappersByDir.get(d) ?? []) routes.push({ path: route, file: w, source: "filesystem" });
  }
  const rootLayout = (wrappersByDir.get(dir) ?? []).filter((w) => baseName(w).startsWith("layout."));
  if (!routes.length) notes.add(`No page files found under ${dir || "."} (nextjs-app).`);
  return { routes, globalFiles: rootLayout, notes: [...notes] };
}

/** Pages Router: every script file under `<dir>` except `api/` and `_`-prefixed specials is a route; `_app`/`_document` wrap all. */
export function nextPagesRoutes(files: Map<string, string>, dirRaw: string): NextRoutes {
  const dir = norm(dirRaw);
  const prefix = dir ? dir + "/" : "";
  const notes = new Set<string>();
  const all = [...files.keys()].filter((f) => f.startsWith(prefix)).sort();
  const special = all.filter((f) => PAGES_SPECIAL.test(f.slice(prefix.length)));
  const routes: RouteRef[] = [];
  for (const f of all) {
    const rel = f.slice(prefix.length);
    if (rel.startsWith("api/") || !SCRIPT.test(rel) || /\.(?:test|spec|stories)\./.test(rel)) continue;
    const parts = rel.replace(SCRIPT, "").split("/");
    if (parts[parts.length - 1]!.startsWith("_")) continue; // _app, _document, _error
    if (parts[parts.length - 1] === "index") parts.pop();
    const route = toPath(parts.map((s) => segment(s, notes)));
    routes.push({ path: route, file: f, source: "filesystem" });
    for (const s of special) routes.push({ path: route, file: s, source: "filesystem" });
  }
  if (!routes.length) notes.add(`No page files found under ${dir || "."} (nextjs-pages).`);
  return { routes, globalFiles: special, notes: [...notes] };
}
