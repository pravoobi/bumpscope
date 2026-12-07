import path from "node:path";
import { Node, type ClassDeclaration, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { packageOfSpecifier } from "@bumpscope/core";
import type { LoadedProject } from "./project";

export type DecoratorKind = "component" | "directive" | "pipe" | "module";
const DECORATORS: Record<string, DecoratorKind> = { Component: "component", Directive: "directive", Pipe: "pipe", NgModule: "module" };

export interface LocalClass {
  name: string;
  file: string;
  kind: DecoratorKind;
  /** Metadata object properties (initializer nodes). */
  props: Map<string, Node>;
  sf: SourceFile;
  cls: ClassDeclaration;
  /** Component / directive selector, or `|name` for pipes. */
  selector?: string;
}

export type Ref = { pkg: string } | { file: string; name: string };

const strOf = (n: Node | undefined): string | undefined =>
  n && (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) ? n.getLiteralText() : undefined;

function metaProps(obj: ObjectLiteralExpression): Map<string, Node> {
  const m = new Map<string, Node>();
  for (const p of obj.getProperties()) {
    if (Node.isPropertyAssignment(p)) m.set(p.getName().replace(/^["']|["']$/g, ""), p.getInitializerOrThrow());
    else if (Node.isShorthandPropertyAssignment(p)) m.set(p.getName(), p.getNameNode());
  }
  return m;
}

/** Every `@Component` / `@Directive` / `@Pipe` / `@NgModule` class in the project. */
export function discoverClasses(lp: LoadedProject): LocalClass[] {
  const out: LocalClass[] = [];
  for (const sf of lp.project.getSourceFiles()) {
    const file = sf.getFilePath().slice(1);
    if (!sf.getFullText().includes("@")) continue;
    for (const cls of sf.getClasses()) {
      for (const dec of cls.getDecorators()) {
        const kind = DECORATORS[dec.getName()];
        if (!kind) continue;
        const arg = dec.getArguments()[0];
        const props = arg && Node.isObjectLiteralExpression(arg) ? metaProps(arg) : new Map<string, Node>();
        const name = cls.getName() ?? "default";
        const selector = kind === "pipe" ? (strOf(props.get("name")) ? `|${strOf(props.get("name"))}` : undefined) : strOf(props.get("selector"));
        out.push({ name, file, kind, props, sf, cls, ...(selector ? { selector } : {}) });
      }
    }
  }
  return out;
}

export class Registry {
  readonly byKey = new Map<string, LocalClass>();
  readonly modules: LocalClass[] = [];
  constructor(readonly classes: LocalClass[], private lp: LoadedProject) {
    for (const c of classes) {
      this.byKey.set(`${c.file}#${c.name}`, c);
      if (c.kind === "module") this.modules.push(c);
    }
  }

  /** Where does a local identifier used in `sf` come from: an npm package or an internal file/class? */
  resolveRef(name: string, sf: SourceFile, file: string): Ref | undefined {
    for (const imp of sf.getImportDeclarations()) {
      const spec = imp.getModuleSpecifierValue();
      let orig: string | undefined;
      if (imp.getDefaultImport()?.getText() === name) orig = "default";
      for (const n of imp.getNamedImports()) if ((n.getAliasNode() ?? n.getNameNode()).getText() === name) orig = n.getName();
      if (orig === undefined) continue;
      const internal = this.lp.resolve(spec, file);
      if (internal) return { file: internal, name: orig };
      const pkg = packageOfSpecifier(spec);
      return pkg ? { pkg } : undefined;
    }
    if (sf.getClass(name) || sf.getVariableDeclaration(name)) return { file, name };
    return undefined;
  }

  /** Flatten an array-ish expression (arrays, spreads, constants, `Module.forRoot()`) into identifier references with their file context. */
  identsOf(node: Node | undefined, sf: SourceFile, file: string, depth = 0, seen = new Set<Node>()): { name: string; sf: SourceFile; file: string }[] {
    if (!node || depth > 8 || seen.has(node)) return [];
    seen.add(node);
    if (Node.isArrayLiteralExpression(node)) return node.getElements().flatMap((e) => this.identsOf(e, sf, file, depth + 1, seen));
    if (Node.isSpreadElement(node) || Node.isParenthesizedExpression(node) || Node.isAsExpression(node) || Node.isSatisfiesExpression(node)) return this.identsOf(node.getExpression(), sf, file, depth + 1, seen);
    if (Node.isCallExpression(node)) return this.identsOf(node.getExpression(), sf, file, depth + 1, seen);
    if (Node.isPropertyAccessExpression(node)) return this.identsOf(node.getExpression(), sf, file, depth + 1, seen);
    if (Node.isIdentifier(node)) {
      const name = node.getText();
      const ref = this.resolveRef(name, sf, file);
      // A constant array (`const SHARED = [A, B]`) expands; a class stays an identifier.
      const target = ref && "file" in ref ? this.lp.project.getSourceFile(`/${ref.file}`) : sf;
      const varName = ref && "file" in ref ? ref.name : name;
      const init = target?.getVariableDeclaration(varName)?.getInitializer();
      if (init && target && !(target.getClass(varName))) return this.identsOf(init, target, ref && "file" in ref ? ref.file : file, depth + 1, seen);
      return [{ name, sf, file }];
    }
    return [];
  }

  /** Wanted packages whose symbols are in scope for the given identifier list (modules are followed through their exports). */
  packagesIn(idents: { name: string; sf: SourceFile; file: string }[], wanted: Set<string>, into = new Set<string>(), seen = new Set<string>()): Set<string> {
    for (const id of idents) {
      const ref = this.resolveRef(id.name, id.sf, id.file);
      if (!ref) continue;
      if ("pkg" in ref) { if (wanted.has(ref.pkg)) into.add(ref.pkg); continue; }
      const key = `${ref.file}#${ref.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const mod = this.byKey.get(key);
      if (mod?.kind === "module") this.packagesIn(this.identsOf(mod.props.get("exports"), mod.sf, mod.file), wanted, into, seen);
    }
    return into;
  }

  /** Packages whose directives/components/pipes the template of `c` can use. */
  scopeOf(c: LocalClass, wanted: Set<string>): Set<string> {
    const scope = new Set<string>();
    const imports = c.props.get("imports");
    if (imports) this.packagesIn(this.identsOf(imports, c.sf, c.file), wanted, scope);
    for (const m of this.modules) {
      const declared = this.identsOf(m.props.get("declarations"), m.sf, m.file).some((d) => {
        const ref = this.resolveRef(d.name, d.sf, d.file);
        return !!ref && "file" in ref && ref.file === c.file && ref.name === c.name;
      });
      if (declared) this.packagesIn(this.identsOf(m.props.get("imports"), m.sf, m.file), wanted, scope);
    }
    return scope;
  }
}

/** `./x.html` relative to a component file → snapshot key. */
export const relKey = (file: string, rel: string) => path.posix.normalize(path.posix.join(path.posix.dirname(file), rel.replace(/^\.\//, "")));

/** Inline template text and the (1-based) line its first character is on. */
export function inlineTemplate(c: LocalClass): { text: string; line: number } | undefined {
  const t = c.props.get("template");
  if (!t) return undefined;
  const text = strOf(t);
  return text === undefined ? undefined : { text, line: t.getStartLineNumber() };
}

export function templateUrl(c: LocalClass): string | undefined {
  return strOf(c.props.get("templateUrl"));
}

export function styleUrls(c: LocalClass): string[] {
  const one = strOf(c.props.get("styleUrl"));
  const many = c.props.get("styleUrls");
  const out = one ? [one] : [];
  if (many && Node.isArrayLiteralExpression(many)) for (const e of many.getElements()) { const s = strOf(e); if (s) out.push(s); }
  return out;
}
