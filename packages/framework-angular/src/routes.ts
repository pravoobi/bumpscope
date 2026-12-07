import { Node, type ArrayLiteralExpression, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { emitRoutes, type RouteDef, type RouteRef } from "@bumpscope/core";
import type { Registry } from "./components";
import type { LoadedProject } from "./project";

const MAX_DEPTH = 12;
const stringValue = (n: Node | undefined): string | undefined =>
  n && (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) ? n.getLiteralText() : undefined;

function unwrap(n: Node | undefined): Node | undefined {
  while (n && (Node.isParenthesizedExpression(n) || Node.isAsExpression(n) || Node.isSatisfiesExpression(n))) n = n.getExpression();
  return n;
}

function propMap(obj: ObjectLiteralExpression): Map<string, Node> {
  const m = new Map<string, Node>();
  for (const p of obj.getProperties()) {
    if (Node.isPropertyAssignment(p)) m.set(p.getName().replace(/^["']|["']$/g, ""), p.getInitializerOrThrow());
    else if (Node.isShorthandPropertyAssignment(p)) m.set(p.getName(), p.getNameNode());
  }
  return m;
}

const TARGET_KEYS = ["component", "loadComponent", "loadChildren", "children", "redirectTo"];
const isRouteObject = (o: ObjectLiteralExpression) => {
  const k = propMap(o);
  return k.has("path") && TARGET_KEYS.some((t) => k.has(t));
};

const ROUTER_CALLS = new Set(["provideRouter", "forRoot", "forChild", "provideRoutes"]);

/** Resolve the first literal `import("./x")` inside an expression to an internal file. */
function importTarget(node: Node, file: string, lp: LoadedProject): string | undefined {
  let found: string | undefined;
  const check = (n: Node) => {
    if (found || !Node.isCallExpression(n) || n.getExpression().getKind() !== 102 /* ImportKeyword */) return;
    const spec = stringValue(n.getArguments()[0]);
    if (spec) found = lp.resolve(spec, file);
  };
  check(node);
  node.forEachDescendant((n) => check(n));
  return found;
}

/** `.then(m => m.NAME)` → NAME (`default` when absent). */
function thenMember(node: Node): string {
  const m = /\.then\(\s*(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*(?:\{\s*return\s+)?\w+\.(\w+)/.exec(node.getText());
  return m?.[3] ?? "default";
}

class Extractor {
  notes: string[] = [];
  constructor(private lp: LoadedProject, private reg: Registry) {}

  /** `component: X` → the file declaring X. */
  componentFile(expr: Node | undefined, sf: SourceFile, file: string): string | undefined {
    const n = unwrap(expr);
    if (!n || !Node.isIdentifier(n)) return undefined;
    const ref = this.reg.resolveRef(n.getText(), sf, file);
    return ref && "file" in ref ? ref.file : undefined;
  }

  /** Route definitions from an expression: array literal, spread, constant, or an imported constant. */
  arrayDefs(node: Node | undefined, sf: SourceFile, file: string, depth: number, seen: Set<Node>): RouteDef[] {
    const n = unwrap(node);
    if (!n || depth > MAX_DEPTH || seen.has(n)) return [];
    seen.add(n);
    if (Node.isArrayLiteralExpression(n)) return this.elements(n, sf, file, depth, seen);
    if (Node.isIdentifier(n)) {
      const name = n.getText();
      const ref = this.reg.resolveRef(name, sf, file);
      if (ref && "file" in ref) {
        const sf2 = this.lp.project.getSourceFile(`/${ref.file}`);
        return sf2 ? this.arrayDefs(sf2.getVariableDeclaration(ref.name)?.getInitializer(), sf2, ref.file, depth + 1, seen) : [];
      }
    }
    return [];
  }

  private elements(arr: ArrayLiteralExpression, sf: SourceFile, file: string, depth: number, seen: Set<Node>): RouteDef[] {
    const out: RouteDef[] = [];
    for (const e of arr.getElements()) {
      if (Node.isObjectLiteralExpression(e)) { const d = this.objectDef(e, sf, file, depth, seen); if (d) out.push(d); }
      else if (Node.isSpreadElement(e)) out.push(...this.arrayDefs(e.getExpression(), sf, file, depth + 1, seen));
    }
    return out;
  }

  private objectDef(obj: ObjectLiteralExpression, sf: SourceFile, file: string, depth: number, seen: Set<Node>): RouteDef | undefined {
    const m = propMap(obj);
    if (!m.has("path") && !m.has("children") && !m.has("component") && !m.has("loadComponent")) return undefined;
    const children: RouteDef[] = [];
    const kids = m.get("children");
    if (kids) children.push(...this.arrayDefs(kids, sf, file, depth + 1, seen));
    const lazy = m.get("loadChildren");
    if (lazy) children.push(...this.lazyChildren(lazy, sf, file, depth + 1, seen));
    const load = m.get("loadComponent");
    const target = this.componentFile(m.get("component"), sf, file) ?? (load ? importTarget(load, file, this.lp) : undefined);
    // A pure redirect renders nothing.
    if (m.has("redirectTo") && !target && !children.length) return undefined;
    return { path: stringValue(unwrap(m.get("path"))), index: false, target, children };
  }

  /** `loadChildren: () => import("./x.routes").then(m => m.ROUTES)` (route array or NgModule with `RouterModule.forChild`). */
  private lazyChildren(expr: Node, sf: SourceFile, file: string, depth: number, seen: Set<Node>): RouteDef[] {
    const target = importTarget(expr, file, this.lp);
    if (!target) {
      this.notes.push(`${file}: loadChildren in ${file} is not a literal import(); its child routes were not followed.`);
      return [];
    }
    const sf2 = this.lp.project.getSourceFile(`/${target}`);
    if (!sf2) return [];
    const member = thenMember(expr);
    if (member === "default") {
      const def = sf2.getExportAssignment((a) => !a.isExportEquals());
      const fromDefault = this.arrayDefs(def?.getExpression(), sf2, target, depth + 1, seen);
      return fromDefault.length ? fromDefault : this.routerArrays(sf2, target, depth, seen);
    }
    const decl = sf2.getVariableDeclaration(member);
    if (decl) return this.arrayDefs(decl.getInitializer(), sf2, target, depth + 1, seen);
    // NgModule: the routes live in `RouterModule.forChild(...)` of that module's file.
    return this.routerArrays(sf2, target, depth, seen);
  }

  /** Arrays passed to provideRouter / RouterModule.forRoot|forChild, or typed `Routes`; falls back to arrays of route-looking objects. */
  routerArrays(sf: SourceFile, file: string, depth: number, seen: Set<Node>): RouteDef[] {
    const out: RouteDef[] = [];
    let found = false;
    sf.forEachDescendant((n) => {
      if (Node.isCallExpression(n) && ROUTER_CALLS.has(n.getExpression().getText().split(".").pop()!)) {
        const defs = this.arrayDefs(n.getArguments()[0], sf, file, depth + 1, seen);
        if (defs.length) { out.push(...defs); found = true; }
      }
      if (Node.isVariableDeclaration(n) && /\bRoutes\b/.test(n.getTypeNode()?.getText() ?? "")) {
        const defs = this.arrayDefs(n.getInitializer(), sf, file, depth + 1, seen);
        if (defs.length) { out.push(...defs); found = true; }
      }
    });
    if (found) return out;
    sf.forEachDescendant((n) => {
      if (!Node.isArrayLiteralExpression(n)) return;
      if (!n.getElements().some((e) => Node.isObjectLiteralExpression(e) && isRouteObject(e))) return;
      if (n.getAncestors().some((a) => Node.isObjectLiteralExpression(a) && isRouteObject(a))) return;
      out.push(...this.elements(n, sf, file, depth + 1, seen));
    });
    return out;
  }
}

export function extractAngularRoutes(lp: LoadedProject, reg: Registry, files: string[], known: Map<string, string>): { routes: RouteRef[]; notes: string[] } {
  const ex = new Extractor(lp, reg);
  const routes: RouteRef[] = [];
  const notes: string[] = [];
  for (const raw of files) {
    const file = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    const sf = lp.project.getSourceFile(`/${file}`);
    if (!sf || !known.has(file)) { notes.push(`Route file ${raw} not found.`); continue; }
    const defs = ex.routerArrays(sf, file, 0, new Set());
    const before = routes.length;
    routes.push(...emitRoutes(defs, file).map((r) => ({ ...r, source: "config" as const })));
    if (routes.length === before) notes.push(`No routes found in ${raw} (angular-router).`);
  }
  notes.push(...ex.notes);
  return { routes, notes };
}
