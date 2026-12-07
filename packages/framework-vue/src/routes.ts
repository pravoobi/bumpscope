import { Node, type ArrayLiteralExpression, type Expression, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { emitRoutes, type RouteDef, type RouteRef } from "@bumpscope/core";
import type { LoadedProject } from "./project";

const stringValue = (n: Node | undefined): string | undefined => (n && (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) ? n.getLiteralText() : undefined);

function unwrap(n: Node | undefined): Node | undefined {
  while (n && (Node.isParenthesizedExpression(n) || Node.isAsExpression(n) || Node.isSatisfiesExpression(n) || Node.isNonNullExpression(n))) n = n.getExpression();
  return n;
}

const prop = (obj: ObjectLiteralExpression, name: string) => {
  const p = obj.getProperty(name);
  return p && Node.isPropertyAssignment(p) ? p.getInitializer() : p && Node.isShorthandPropertyAssignment(p) ? p.getNameNode() : undefined;
};

interface Ctx { lp: LoadedProject; notes: string[] }

/** `import("./X.vue")` inside a lazy component (`() => import()`, `defineAsyncComponent(...)`). */
function dynamicImportTarget(node: Node, file: string, ctx: Ctx): string | undefined {
  let found: string | undefined;
  const visit = (n: Node) => {
    if (found !== undefined) return;
    if (Node.isCallExpression(n) && n.getExpression().getKind() === 102) {
      const spec = stringValue(n.getArguments()[0]);
      if (spec) found = ctx.lp.resolve(spec, file);
      return;
    }
    n.forEachChild(visit);
  };
  visit(node);
  return found;
}

function importedFile(name: string, sf: SourceFile, file: string, ctx: Ctx): { file: string; exported: string } | undefined {
  for (const imp of sf.getImportDeclarations()) {
    const def = imp.getDefaultImport()?.getText() === name;
    const named = imp.getNamedImports().find((s) => (s.getAliasNode() ?? s.getNameNode()).getText() === name);
    if (!def && !named) continue;
    const target = ctx.lp.resolve(imp.getModuleSpecifierValue(), file);
    return target ? { file: target, exported: def ? "default" : named!.getName() } : undefined;
  }
  return undefined;
}

/** What file renders this `component:` value. */
function targetOf(expr: Node | undefined, sf: SourceFile, file: string, ctx: Ctx): string | undefined {
  const e = unwrap(expr);
  if (!e) return undefined;
  if (Node.isIdentifier(e)) {
    const imp = importedFile(e.getText(), sf, file, ctx);
    if (imp) return imp.file;
    const init = sf.getVariableDeclaration(e.getText())?.getInitializer();
    return init ? dynamicImportTarget(init, file, ctx) ?? file : undefined;
  }
  return dynamicImportTarget(e, file, ctx);
}

type Source = { arr: ArrayLiteralExpression; sf: SourceFile; file: string };

/** An array literal from an expression, a local variable, or another file's export. */
function arrayFrom(expr: Node | undefined, sf: SourceFile, file: string, ctx: Ctx, depth = 0): Source | undefined {
  const e = unwrap(expr);
  if (!e || depth > 5) return undefined;
  if (Node.isArrayLiteralExpression(e)) return { arr: e, sf, file };
  if (!Node.isIdentifier(e)) return undefined;
  const local = sf.getVariableDeclaration(e.getText())?.getInitializer();
  if (local) return arrayFrom(local, sf, file, ctx, depth + 1);
  const imp = importedFile(e.getText(), sf, file, ctx);
  const other = imp && ctx.lp.sourceOf(imp.file);
  if (!imp || !other) return undefined;
  if (imp.exported === "default") {
    const d = other.getExportAssignment((a) => !a.isExportEquals());
    return arrayFrom(d?.getExpression(), other, imp.file, ctx, depth + 1);
  }
  return arrayFrom(other.getVariableDeclaration(imp.exported)?.getInitializer(), other, imp.file, ctx, depth + 1);
}

function defsOf(src: Source, ctx: Ctx, depth = 0): RouteDef[] {
  const defs: RouteDef[] = [];
  if (depth > 8) return defs;
  for (const el of src.arr.getElements()) {
    if (Node.isSpreadElement(el)) {
      const inner = arrayFrom(el.getExpression(), src.sf, src.file, ctx);
      if (inner) defs.push(...defsOf(inner, ctx, depth + 1)); else ctx.notes.push(`${src.file}: a spread of routes could not be resolved.`);
      continue;
    }
    const o = unwrap(el as Expression);
    if (!o || !Node.isObjectLiteralExpression(o)) continue;
    const children = prop(o, "children");
    const childSrc = children && arrayFrom(children, src.sf, src.file, ctx);
    let target = targetOf(prop(o, "component"), src.sf, src.file, ctx);
    const named = unwrap(prop(o, "components"));
    if (!target && named && Node.isObjectLiteralExpression(named)) target = targetOf(prop(named, "default") ?? named.getProperties().map((p) => (Node.isPropertyAssignment(p) ? p.getInitializer() : undefined)).find(Boolean), src.sf, src.file, ctx);
    const path = stringValue(prop(o, "path"));
    const kids = childSrc ? defsOf(childSrc, ctx, depth + 1) : [];
    if (!target && !kids.length) continue; // a redirect or an unreadable record
    defs.push({ path, index: path === "", target, children: kids });
  }
  return defs;
}

const ROUTE_TYPE = /RouteRecordRaw|RouteRecord\b/;

/** Route arrays of a file: `createRouter({ routes })`, anything typed `RouteRecordRaw[]`, or a variable called `routes`. */
function routeArrays(sf: SourceFile, file: string, ctx: Ctx): Source[] {
  const found = new Map<Node, Source>();
  const add = (s: Source | undefined) => { if (s) found.set(s.arr, s); };
  sf.forEachDescendant((n) => {
    if (Node.isCallExpression(n) && /(?:^|\.)createRouter$/.test(n.getExpression().getText())) {
      const arg = unwrap(n.getArguments()[0]);
      if (arg && Node.isObjectLiteralExpression(arg)) add(arrayFrom(prop(arg, "routes"), sf, file, ctx));
    } else if (Node.isVariableDeclaration(n)) {
      const typed = n.getTypeNode()?.getText() ?? "";
      if (ROUTE_TYPE.test(typed) || n.getName() === "routes") add(arrayFrom(n.getInitializer(), sf, file, ctx));
    }
  });
  const export_ = sf.getExportAssignment((a) => !a.isExportEquals());
  const exported = unwrap(export_?.getExpression());
  if (exported && Node.isArrayLiteralExpression(exported)) add({ arr: exported, sf, file });
  return [...found.values()];
}

export function extractVueRoutes(lp: LoadedProject, files: string[], known: Map<string, string>): { routes: RouteRef[]; notes: string[] } {
  const ctx: Ctx = { lp, notes: [] };
  const routes: RouteRef[] = [];
  for (const file of files) {
    const sf = known.has(file) ? lp.sourceOf(file) : undefined;
    if (!sf) { ctx.notes.push(`Route file ${file} not found.`); continue; }
    const arrays = routeArrays(sf, file, ctx);
    if (!arrays.length) ctx.notes.push(`${file}: no vue-router route array found (createRouter({ routes }), a RouteRecordRaw[] or a variable named routes).`);
    for (const a of arrays) emitRoutes(defsOf(a, ctx), a.file, "/", [], routes);
  }
  return { routes, notes: ctx.notes };
}
