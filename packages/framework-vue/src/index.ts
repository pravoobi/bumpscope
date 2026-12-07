import { Node } from "ts-morph";
import { annotationRoutes, dedupeRoutes, type ApiChange, type FrameworkAdapter, type RouteRef, type SourceAnalysis, type UsageSite } from "@bumpscope/core";
import { nuxtPagesRoutes } from "./nuxt";
import { loadProject } from "./project";
import { vueComponents } from "./props";
import { extractVueRoutes } from "./routes";
import { pascal, scanTemplate } from "./template";
import { findScriptUsages } from "./usage";

export { vueComponents } from "./props";
export { nuxtPagesRoutes } from "./nuxt";

const CRITICAL = ["vue", "vue-router", "pinia", "vuex", "nuxt", "@vueuse/core"];
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** Component name of a .vue file: `components/UiButton.vue` → UiButton, `components/Card/index.vue` → Card. */
function componentName(file: string): string {
  const stem = base(file).replace(/\.vue$/, "");
  if (stem === "index") return pascal(base(file.slice(0, Math.max(0, file.lastIndexOf("/")))));
  return pascal(stem);
}

export const vueAdapter: FrameworkAdapter = {
  id: "vue",
  detect: (deps) => deps.has("vue") || deps.has("nuxt"),
  components: vueComponents,
  criticalPackages: CRITICAL,

  async analyzeSource(snapshot, { packages, config }): Promise<SourceAnalysis> {
    const lp = await loadProject(snapshot);
    const notes: string[] = [];
    const usages: UsageSite[] = [];
    const graph = new Map<string, string[]>();
    const addEdge = (from: string, to: string) => { const l = graph.get(from) ?? graph.set(from, []).get(from)!; if (!l.includes(to)) l.push(to); };
    let unresolvedImports = 0;
    let dynamicNonLiteral = 0;
    let sfcErrors = 0;

    const locals = new Map<string, string[]>();
    for (const f of snapshot.files.keys()) if (f.endsWith(".vue")) (locals.get(componentName(f)) ?? locals.set(componentName(f), []).get(componentName(f))!).push(f);

    for (const sf of lp.project.getSourceFiles()) {
      const file = sf.getFilePath().slice(1).replace(/\.vue\.ts$/, ".vue");
      const deps = new Set<string>();
      for (const lit of sf.getImportStringLiterals()) {
        const spec = lit.getLiteralText();
        const resolved = lp.resolve(spec, file);
        if (resolved) deps.add(resolved);
        else if (spec.startsWith(".") && !lp.isAsset(spec)) unresolvedImports++;
      }
      sf.forEachDescendant((n) => {
        if (Node.isCallExpression(n) && n.getExpression().getKind() === 102 && n.getArguments()[0] && !Node.isStringLiteral(n.getArguments()[0]!) && !Node.isNoSubstitutionTemplateLiteral(n.getArguments()[0]!)) dynamicNonLiteral++;
      });

      const sfc = lp.sfcs.get(file);
      const text = snapshot.files.get(file) ?? "";
      let mentions = false;
      for (const p of packages) if (text.includes(p)) { mentions = true; break; }
      const found = mentions ? findScriptUsages(sf, file, packages) : { sites: [], bindings: new Map() };
      usages.push(...found.sites);

      if (sfc) {
        sfcErrors += sfc.errors;
        for (const src of sfc.srcs) { const r = lp.resolve(src, file); if (r) deps.add(r); }
        const scan = scanTemplate(sfc, file, found.bindings, packages.size > 0);
        usages.push(...scan.bound, ...scan.calls);
        for (const u of scan.unbound) {
          const local = (locals.get(pascal(u.tag)) ?? []).filter((f) => f !== file);
          if (local.length) { for (const l of local) deps.add(l); continue; } // a project component, not a library
          usages.push({ package: "", symbol: `<${u.tag}>`, file, line: u.line, column: u.column, kind: "template-element", propsUsed: u.props });
        }
      }
      graph.set(file, [...deps].sort());
    }
    if (dynamicNonLiteral) notes.push(`${dynamicNonLiteral} dynamic import() call(s) with non-literal specifiers were not followed.`);
    if (unresolvedImports) notes.push(`${unresolvedImports} relative import(s) could not be resolved (aliases outside tsconfig paths?).`);
    if (sfcErrors) notes.push(`${sfcErrors} single-file component parse error(s); usages in those files may be incomplete.`);

    // Routes.
    const routes: RouteRef[] = annotationRoutes(snapshot.files);
    const globalFiles = new Set<string>();
    for (const rc of config.routes) {
      if (rc.kind === "vue-router") {
        const res = extractVueRoutes(lp, rc.files, snapshot.files);
        routes.push(...res.routes);
        notes.push(...res.notes);
      } else if (rc.kind === "nuxt-pages") {
        const res = nuxtPagesRoutes(snapshot.files, rc.dir);
        routes.push(...res.routes);
        for (const g of res.globalFiles) globalFiles.add(g);
        notes.push(...res.notes);
      } else if (rc.kind === "manual") {
        for (const [p, f] of Object.entries(rc.map)) {
          const file = f.replace(/\\/g, "/").replace(/^\.\//, "");
          if (snapshot.files.has(file)) routes.push({ path: p, file, source: "config" }); else notes.push(`Manual route ${p}: file ${f} not found.`);
        }
      } else notes.push(`Route kind "${rc.kind}" is not a Vue route kind; ignored.`);
    }

    // Global files: the root component passed to createApp().
    for (const sf of lp.project.getSourceFiles()) {
      const file = sf.getFilePath().slice(1).replace(/\.vue\.ts$/, ".vue");
      if (!/create(?:SSR)?App/.test(sf.getFullText())) continue;
      sf.forEachDescendant((n) => {
        if (!Node.isCallExpression(n) || !/^create(?:SSR)?App$/.test(n.getExpression().getText())) return;
        const arg = n.getArguments()[0];
        if (!arg || !Node.isIdentifier(arg)) return;
        for (const imp of sf.getImportDeclarations()) {
          if (imp.getDefaultImport()?.getText() !== arg.getText() && !imp.getNamedImports().some((s) => (s.getAliasNode() ?? s.getNameNode()).getText() === arg.getText())) continue;
          const target = lp.resolve(imp.getModuleSpecifierValue(), file);
          if (target) globalFiles.add(target);
        }
      });
    }
    if (!globalFiles.size) notes.push("No createApp(Root) call found; the app shell is not treated as global.");

    return { usages, routes: dedupeRoutes(routes), graph, globalFiles: [...globalFiles].sort(), unresolvedImports, notes };
  },

  /** Components used without an import (global registration, auto-import) are matched to changed library components by name. */
  refineUsages(usages, api) {
    const byName = new Map<string, ApiChange[]>();
    for (const a of api as ApiChange[]) {
      const name = pascal(a.symbol === "default" ? base(a.entry).replace(/\.\w+$/, "") : a.symbol);
      (byName.get(name) ?? byName.set(name, []).get(name)!).push(a);
    }
    const out: UsageSite[] = [];
    for (const u of usages) {
      if (u.package !== "") { out.push(u); continue; }
      const seen = new Set<string>();
      for (const a of byName.get(pascal(u.symbol.slice(1, -1))) ?? []) {
        const key = `${a.package}|${a.entry}|${a.symbol}`;
        if (!seen.has(key)) { seen.add(key); out.push({ ...u, package: a.package, symbol: a.symbol, entry: a.entry }); }
      }
    }
    return out;
  },
};
