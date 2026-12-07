import { Node } from "ts-morph";
import { annotationRoutes, dedupeRoutes, type ApiChange, type FrameworkAdapter, type RouteRef, type SourceAnalysis, type UsageSite } from "@bumpscope/core";
import { discoverClasses, inlineTemplate, Registry, relKey, styleUrls, templateUrl } from "./components";
import { angularComponents } from "./detect";
import { loadProject } from "./project";
import { extractAngularRoutes } from "./routes";
import { parseSelector, selectorMatches, type SiteKind } from "./selectors";
import { createScanner, type TemplateScan } from "./templates";
import { findUsagesInFile } from "./usage";

export { angularComponents } from "./detect";
export { parseSelector, selectorMatches } from "./selectors";
export { createScanner } from "./templates";

const CRITICAL = ["@angular/core", "@angular/common", "@angular/router", "@angular/platform-browser", "@angular/forms", "@angular/material", "@angular/cdk", "rxjs", "zone.js"];

const encode = (kind: SiteKind, name: string) => (kind === "element" ? `<${name}>` : kind === "attr" ? `[${name}]` : `|${name}`);
const decode = (symbol: string): { kind: SiteKind; name: string } => ({ kind: symbol[0] === "<" ? "element" : symbol[0] === "[" ? "attr" : "pipe", name: symbol.replace(/^[<[|]|[>\]]$/g, "") });

export const angularAdapter: FrameworkAdapter = {
  id: "angular",
  detect: (deps) => deps.has("@angular/core"),
  components: angularComponents,
  extraFiles: /\.html$/i,
  criticalPackages: CRITICAL,

  async analyzeSource(snapshot, { packages, config }): Promise<SourceAnalysis> {
    const lp = loadProject(snapshot);
    const assets = snapshot.assets ?? new Map<string, string>();
    const notes: string[] = [];
    const usages: UsageSite[] = [];
    const graph = new Map<string, string[]>();
    const addEdge = (from: string, to: string) => { const l = graph.get(from) ?? graph.set(from, []).get(from)!; if (!l.includes(to)) l.push(to); };
    let unresolvedImports = 0;
    let dynamicNonLiteral = 0;

    for (const sf of lp.project.getSourceFiles()) {
      const file = sf.getFilePath().slice(1);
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
      graph.set(file, [...deps].sort());
      const text = snapshot.files.get(file) ?? "";
      let mentions = false;
      for (const p of packages) if (text.includes(p)) { mentions = true; break; }
      if (mentions) usages.push(...findUsagesInFile(sf, file, packages));
    }
    if (dynamicNonLiteral) notes.push(`${dynamicNonLiteral} dynamic import() call(s) with non-literal specifiers were not followed.`);
    if (unresolvedImports) notes.push(`${unresolvedImports} relative import(s) could not be resolved (aliases outside tsconfig paths?).`);

    // Components: templates (inline and templateUrl), template → local component edges, and template usages of library selectors.
    const reg = new Registry(discoverClasses(lp), lp);
    const local = reg.classes.filter((c) => c.selector && c.kind !== "module").map((c) => ({ c, alts: parseSelector(c.selector!) }));
    let scanner: ((text: string, url: string) => TemplateScan) | undefined;
    let templates = 0, missingTemplates = 0, unparsable = 0, errors = 0;
    for (const c of reg.classes) {
      if (c.kind !== "component") continue;
      const url = templateUrl(c);
      const inline = inlineTemplate(c);
      let key = c.file, text: string | undefined, firstLine = 1;
      if (inline) { text = inline.text; firstLine = inline.line; }
      else if (url) {
        key = relKey(c.file, url);
        text = assets.get(key);
        if (text === undefined) { missingTemplates++; continue; }
        addEdge(c.file, key);
        if (!graph.has(key)) graph.set(key, []);
      } else if (c.props.has("template")) { unparsable++; continue; }
      if (text === undefined) continue;
      for (const s of styleUrls(c)) addEdge(c.file, relKey(c.file, s));

      templates++;
      scanner ??= await createScanner();
      const scan = scanner(text, key);
      errors += scan.errors;
      const scope = reg.scopeOf(c, packages);
      for (const site of scan.sites) {
        for (const l of local) if (l.c.file !== c.file && selectorMatches(l.alts, site.kind, site.name)) addEdge(key, l.c.file);
        for (const pkg of scope) {
          usages.push({ package: pkg, symbol: encode(site.kind, site.name), file: key, line: firstLine + site.line, column: site.col + 1, kind: "template-element", propsUsed: site.props });
        }
      }
    }
    if (missingTemplates) notes.push(`${missingTemplates} component(s) reference a templateUrl that was not found in the repository.`);
    if (unparsable) notes.push(`${unparsable} component(s) have a computed inline template that cannot be read statically.`);
    if (errors) notes.push(`${errors} template(s) had parse errors; usages in them may be incomplete.`);
    for (const [k, v] of graph) graph.set(k, [...new Set(v)].sort());

    // Routes.
    const routes: RouteRef[] = annotationRoutes(snapshot.files);
    for (const rc of config.routes) {
      if (rc.kind === "angular-router") {
        const res = extractAngularRoutes(lp, reg, rc.files, snapshot.files);
        routes.push(...res.routes);
        notes.push(...res.notes);
      } else if (rc.kind === "manual") {
        for (const [p, f] of Object.entries(rc.map)) {
          const file = f.replace(/\\/g, "/").replace(/^\.\//, "");
          if (snapshot.files.has(file)) routes.push({ path: p, file, source: "config" });
          else notes.push(`Manual route ${p}: file ${f} not found.`);
        }
      } else {
        notes.push(`Route kind "${rc.kind}" is not an Angular route kind; ignored.`);
      }
    }

    // Global files: the bootstrapped component/module and the application config.
    const globalFiles = new Set<string>();
    for (const sf of lp.project.getSourceFiles()) {
      const file = sf.getFilePath().slice(1);
      if (!/bootstrap(?:Application|Module)/.test(sf.getFullText())) continue;
      sf.forEachDescendant((n) => {
        if (!Node.isCallExpression(n) || !/bootstrap(?:Application|Module)$/.test(n.getExpression().getText())) return;
        for (const a of n.getArguments()) {
          if (!Node.isIdentifier(a)) continue;
          const ref = reg.resolveRef(a.getText(), sf, file);
          if (ref && "file" in ref) globalFiles.add(ref.file);
        }
      });
    }
    for (const c of reg.classes) if (c.kind === "component" && c.selector === "app-root") globalFiles.add(c.file);
    if (!globalFiles.size) notes.push("No bootstrapApplication()/bootstrapModule() call found; the app shell is not treated as global.");

    return { usages, routes: dedupeRoutes(routes), graph, globalFiles: [...globalFiles].sort(), unresolvedImports, notes };
  },

  /** Map template-selector usages (`<ui-button>`, `[uiTooltip]`, `|uiDate`) to the class symbols of the changed API; unmatched ones are dropped. */
  refineUsages(usages, api) {
    const byPkg = new Map<string, { symbol: string; entry: string; alts: ReturnType<typeof parseSelector> }[]>();
    const seen = new Set<string>();
    for (const a of api as ApiChange[]) {
      if (!a.selector || seen.has(`${a.package}|${a.entry}|${a.symbol}`)) continue;
      seen.add(`${a.package}|${a.entry}|${a.symbol}`);
      (byPkg.get(a.package) ?? byPkg.set(a.package, []).get(a.package)!).push({ symbol: a.symbol, entry: a.entry, alts: parseSelector(a.selector) });
    }
    const out: UsageSite[] = [];
    for (const u of usages) {
      if (u.kind !== "template-element") { out.push(u); continue; }
      const { kind, name } = decode(u.symbol);
      for (const cand of byPkg.get(u.package) ?? []) {
        if (selectorMatches(cand.alts, kind, name)) out.push({ ...u, symbol: cand.symbol, entry: cand.entry });
      }
    }
    return out;
  },
};

