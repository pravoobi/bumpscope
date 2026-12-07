import { Node, type ArrayLiteralExpression, type Expression, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { annotationRoutes, dedupeRoutes, emitRoutes, joinPaths, type RouteDef, type RouteRef } from "@bumpscope/core";

import { nextAppRoutes, nextPagesRoutes } from "./next";
import type { LoadedProject } from "./project";

const ROUTER_CALLS = new Set(["createBrowserRouter", "createHashRouter", "createMemoryRouter", "useRoutes", "createStaticRouter"]);
const WRAPPERS = new Set(["Suspense", "Fragment", "StrictMode", "ErrorBoundary", "React.Fragment", "React.Suspense", "Outlet"]);

const stringValue = (n: Node | undefined): string | undefined =>
  n && (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) ? n.getLiteralText() : undefined;

/** Unwrap `{"/x"}` JSX expressions, `as const`, parentheses. */
function unwrap(n: Node | undefined): Node | undefined {
  while (n && (Node.isJsxExpression(n) || Node.isParenthesizedExpression(n) || Node.isAsExpression(n) || Node.isSatisfiesExpression(n))) n = n.getExpression();
  return n;
}

class Resolver {
  constructor(private lp: LoadedProject) {}

  /** `./page` or `@/page` from `file` → internal file. */
  fromSpecifier(spec: string, file: string) {
    return this.lp.resolve(spec, file);
  }

  /** Identifier used as a component: imported (→ that file), or local (→ its lazy() target or this file). */
  fromIdentifier(name: string, sf: SourceFile, file: string): string | undefined {
    for (const imp of sf.getImportDeclarations()) {
      const hit = imp.getDefaultImport()?.getText() === name || imp.getNamedImports().some((s) => (s.getAliasNode() ?? s.getNameNode()).getText() === name) || imp.getNamespaceImport()?.getText() === name;
      if (hit) return this.fromSpecifier(imp.getModuleSpecifierValue(), file);
    }
    const decl = sf.getVariableDeclaration(name);
    const init = decl?.getInitializer();
    if (init) return this.dynamicImportTarget(init, sf, file) ?? file;
    if (sf.getFunction(name) || sf.getClass(name)) return file;
    return undefined;
  }

  dynamicImportTarget(node: Node, sf: SourceFile, file: string): string | undefined {
    let found: string | undefined;
    const check = (n: Node) => {
      if (found || !Node.isCallExpression(n) || n.getExpression().getKind() !== 102 /* ImportKeyword */) return;
      const spec = stringValue(n.getArguments()[0]);
      if (spec) found = this.fromSpecifier(spec, file);
    };
    check(node);
    node.forEachDescendant((n) => check(n));
    return found;
  }

  /** Target for `element: <X/>`, `Component: X`, `lazy: () => import("./x")`. */
  target(expr: Node | undefined, sf: SourceFile, file: string): string | undefined {
    const n = unwrap(expr);
    if (!n) return undefined;
    if (Node.isIdentifier(n)) return this.fromIdentifier(n.getText(), sf, file);
    if (Node.isJsxElement(n) || Node.isJsxSelfClosingElement(n) || Node.isJsxFragment(n)) {
      const tags = [n, ...n.getDescendants()].flatMap((d) => (Node.isJsxOpeningElement(d) ? [d.getTagNameNode()] : Node.isJsxSelfClosingElement(d) ? [d.getTagNameNode()] : []));
      for (const tag of tags) {
        const text = tag.getText();
        if (/^[a-z]/.test(text) || WRAPPERS.has(text)) continue;
        const root = Node.isPropertyAccessExpression(tag) ? tag.getExpression().getText() : text;
        const f = this.fromIdentifier(root, sf, file);
        if (f && f !== file) return f;
      }
      return file;
    }
    return this.dynamicImportTarget(n, sf, file);
  }
}

// ---------- object routes ----------

function propMap(obj: ObjectLiteralExpression): Map<string, Node> {
  const m = new Map<string, Node>();
  for (const p of obj.getProperties()) {
    if (Node.isPropertyAssignment(p)) m.set(p.getName().replace(/^["']|["']$/g, ""), p.getInitializerOrThrow());
    else if (Node.isShorthandPropertyAssignment(p)) m.set(p.getName(), p.getNameNode());
    else if (Node.isMethodDeclaration(p)) m.set(p.getName(), p);
  }
  return m;
}

const isRouteObject = (obj: ObjectLiteralExpression) => {
  const keys = propMap(obj);
  return (keys.has("path") || keys.has("index")) && ["element", "Component", "component", "lazy", "children", "render"].some((k) => keys.has(k)) || (keys.has("index") && keys.size > 1);
};

function objectToDef(obj: ObjectLiteralExpression, sf: SourceFile, file: string, r: Resolver): RouteDef {
  const m = propMap(obj);
  const children: RouteDef[] = [];
  const kids = unwrap(m.get("children"));
  if (kids && Node.isArrayLiteralExpression(kids)) children.push(...arrayToDefs(kids, sf, file, r));
  const targetExpr = m.get("element") ?? m.get("Component") ?? m.get("component") ?? m.get("lazy");
  return {
    path: stringValue(unwrap(m.get("path"))),
    index: unwrap(m.get("index"))?.getText() === "true",
    target: r.target(targetExpr, sf, file),
    children,
  };
}

function arrayToDefs(arr: ArrayLiteralExpression, sf: SourceFile, file: string, r: Resolver): RouteDef[] {
  return arr.getElements().flatMap((e) => (Node.isObjectLiteralExpression(e) ? [objectToDef(e, sf, file, r)] : []));
}

function routeArrays(sf: SourceFile): ArrayLiteralExpression[] {
  const found = new Set<ArrayLiteralExpression>();
  const fromExpr = (e: Expression | Node | undefined) => {
    const n = unwrap(e);
    if (!n) return;
    if (Node.isArrayLiteralExpression(n)) found.add(n);
    else if (Node.isIdentifier(n)) {
      const init = unwrap(sf.getVariableDeclaration(n.getText())?.getInitializer());
      if (init && Node.isArrayLiteralExpression(init)) found.add(init);
    }
  };
  sf.forEachDescendant((n) => {
    if (Node.isCallExpression(n) && ROUTER_CALLS.has(n.getExpression().getText().split(".").pop()!)) fromExpr(n.getArguments()[0]);
    if (Node.isVariableDeclaration(n) && /RouteObject/.test(n.getTypeNode()?.getText() ?? "")) fromExpr(n.getInitializer());
  });
  if (found.size) return [...found];
  // Fallback: outermost arrays of route-looking objects.
  sf.forEachDescendant((n) => {
    if (!Node.isArrayLiteralExpression(n)) return;
    const objs = n.getElements().filter(Node.isObjectLiteralExpression);
    if (!objs.length || !objs.some(isRouteObject)) return;
    if (n.getAncestors().some((a) => Node.isObjectLiteralExpression(a) && isRouteObject(a))) return;
    found.add(n);
  });
  return [...found];
}

// ---------- JSX routes ----------

const isRouteTag = (tag: string) => tag === "Route" || tag.endsWith(".Route");

function jsxAttrs(el: Node): Map<string, Node | undefined> {
  const m = new Map<string, Node | undefined>();
  const attrs = Node.isJsxElement(el) ? el.getOpeningElement().getAttributes() : Node.isJsxSelfClosingElement(el) ? el.getAttributes() : [];
  for (const a of attrs) if (Node.isJsxAttribute(a)) m.set(a.getNameNode().getText(), a.getInitializer());
  return m;
}

function jsxToDef(el: Node, sf: SourceFile, file: string, r: Resolver): RouteDef {
  const a = jsxAttrs(el);
  const children = Node.isJsxElement(el) ? el.getJsxChildren().flatMap((c) => (jsxIsRoute(c) ? [jsxToDef(c, sf, file, r)] : [])) : [];
  const attrValue = (n: string) => { const v = a.get(n); return Node.isStringLiteral(v) ? v.getLiteralText() : stringValue(unwrap(v)); };
  return {
    path: attrValue("path"),
    index: a.has("index"),
    target: r.target(a.get("element") ?? a.get("Component") ?? a.get("lazy"), sf, file),
    children,
  };
}
const jsxIsRoute = (n: Node): boolean =>
  (Node.isJsxElement(n) && isRouteTag(n.getOpeningElement().getTagNameNode().getText())) || (Node.isJsxSelfClosingElement(n) && isRouteTag(n.getTagNameNode().getText()));

function jsxRootRoutes(sf: SourceFile): Node[] {
  const out: Node[] = [];
  sf.forEachDescendant((n) => {
    if (jsxIsRoute(n) && !n.getAncestors().some((a) => jsxIsRoute(a))) out.push(n);
  });
  return out;
}

// ---------- emit ----------

export interface RouteExtraction {
  routes: RouteRef[];
  notes: string[];
  /** Files rendered for every route (Next.js root layout, _app). */
  globalFiles?: string[];
}

export function extractRoutes(
  lp: LoadedProject,
  config: { kind: string; files?: string[]; map?: Record<string, string>; dir?: string },
  files: Map<string, string>,
): RouteExtraction {
  const r = new Resolver(lp);
  const routes: RouteRef[] = [];
  const notes: string[] = [];
  const globalFiles: string[] = [];
  const norm = (f: string) => f.replace(/\\/g, "/").replace(/^\.\//, "");

  if (config.kind === "manual") {
    for (const [p, f] of Object.entries(config.map ?? {})) {
      if (files.has(norm(f))) routes.push({ path: p, file: norm(f), source: "config" });
      else notes.push(`Manual route ${p}: file ${f} not found.`);
    }
  } else if (config.kind === "react-router-object" || config.kind === "react-router-jsx") {
    for (const raw of config.files ?? []) {
      const file = norm(raw);
      const sf = lp.project.getSourceFile(`/${file}`);
      if (!sf) { notes.push(`Route file ${raw} not found.`); continue; }
      const defs =
        config.kind === "react-router-object"
          ? routeArrays(sf).flatMap((arr) => arrayToDefs(arr, sf, file, r))
          : jsxRootRoutes(sf).map((el) => jsxToDef(el, sf, file, r));
      const before = routes.length;
      // JSX top-level <Route> elements share one implicit root; object arrays are independent.
      routes.push(...emitRoutes(defs, file));
      if (routes.length === before) notes.push(`No routes found in ${raw} (${config.kind}).`);
    }
  } else if (config.kind === "nextjs-app" || config.kind === "nextjs-pages") {
    const res = (config.kind === "nextjs-app" ? nextAppRoutes : nextPagesRoutes)(files, config.dir ?? "");
    routes.push(...res.routes);
    globalFiles.push(...res.globalFiles);
    notes.push(...res.notes);
  } else {
    notes.push(`Route kind "${config.kind}" is not supported yet.`);
  }
  return { routes, notes, globalFiles };
}


export { annotationRoutes, dedupeRoutes, emitRoutes, joinPaths };
export type { RouteDef };
