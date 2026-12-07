import { Node, type CallExpression, type NewExpression, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { dottedKeys, packageOfSpecifier, type ObjNode, type UsageSite } from "@bumpscope/core";

type Binding = { pkg: string; entry: string; symbol: string; ns: boolean };
const CSS = /\.(?:css|scss|sass|less)$/;

/** TS-level usage: imports, re-exports and calls of the wanted packages (templates are scanned separately). */
export function findUsagesInFile(sf: SourceFile, file: string, packages: Set<string>): UsageSite[] {
  const sites: UsageSite[] = [];
  const bindings = new Map<string, Binding>();
  const push = (b: { pkg: string; entry: string }, symbol: string, kind: UsageSite["kind"], node: Node, propsUsed?: string[]) => {
    const { line, column } = sf.getLineAndColumnAtPos(node.getStart());
    sites.push({ package: b.pkg, symbol, entry: b.entry, file, line, column, kind, ...(propsUsed ? { propsUsed } : {}) });
  };

  for (const decl of sf.getImportDeclarations()) {
    const entry = decl.getModuleSpecifierValue();
    const pkg = packageOfSpecifier(entry);
    if (!pkg || !packages.has(pkg)) continue;
    const base = { pkg, entry };
    let any = false;
    const def = decl.getDefaultImport();
    if (def) { bindings.set(def.getText(), { ...base, symbol: "default", ns: false }); push(base, "default", "import", def); any = true; }
    const ns = decl.getNamespaceImport();
    if (ns) { bindings.set(ns.getText(), { ...base, symbol: "*", ns: true }); push(base, "*", "import", ns); any = true; }
    for (const spec of decl.getNamedImports()) {
      const name = spec.getName();
      bindings.set((spec.getAliasNode() ?? spec.getNameNode()).getText(), { ...base, symbol: name, ns: false });
      push(base, name, "import", spec);
      any = true;
    }
    if (!any) push(base, "*", CSS.test(entry) ? "css-import" : "import", decl);
  }
  for (const decl of sf.getExportDeclarations()) {
    const entry = decl.getModuleSpecifierValue();
    const pkg = entry && packageOfSpecifier(entry);
    if (!entry || !pkg || !packages.has(pkg)) continue;
    const named = decl.getNamedExports();
    if (!named.length) push({ pkg, entry }, "*", "import", decl);
    for (const n of named) push({ pkg, entry }, n.getName(), "import", n);
  }
  if (!bindings.size) return sites;

  // Calls: `inject(Token)` is covered by the import; `provideUi()` / `UiModule.forRoot()` / `UI.helper()` are calls of the bound symbol.
  sf.forEachDescendant((node) => {
    if (Node.isNewExpression(node)) {
      const e = node.getExpression();
      const root = Node.isPropertyAccessExpression(e) ? e.getExpression() : e;
      const b = Node.isIdentifier(root) ? bindings.get(root.getText()) : undefined;
      if (b) push(b, b.ns && Node.isPropertyAccessExpression(e) ? e.getName() : b.symbol, "new", node, optionKeys(node, sf));
      return;
    }
    if (!Node.isCallExpression(node)) return;
    const callee = node.getExpression();
    const root = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : callee;
    if (!Node.isIdentifier(root)) return;
    const b = bindings.get(root.getText());
    if (!b) return;
    const symbol = b.ns && Node.isPropertyAccessExpression(callee) ? callee.getName() : b.symbol;
    push(b, symbol, "call", node, optionKeys(node, sf));
  });
  return sites;
}

/** Adapts a ts-morph object literal to the structural form `dottedKeys` reads; unreadable values are reported as unknown. */
function objNode(obj: ObjectLiteralExpression): ObjNode {
  return {
    entries: () =>
      obj.getProperties().map((p) => {
        if (Node.isPropertyAssignment(p)) {
          const init = p.getInitializer();
          return { key: p.getName().replace(/^["']|["']$/g, ""), value: init && Node.isObjectLiteralExpression(init) ? objNode(init) : undefined };
        }
        if (Node.isShorthandPropertyAssignment(p) || Node.isMethodDeclaration(p)) return { key: p.getName() };
        return { key: "*" }; // spread or computed
      }),
  };
}

/**
 * Option keys passed to a call or `new`: keys of object-literal arguments (also through a local `const opts = {…}`).
 * Arguments that could be an options object but cannot be read (identifiers, calls, spreads) add `*`.
 * Arrays, strings, functions and other literals are not options.
 */
export function optionKeys(node: CallExpression | NewExpression, sf: SourceFile): string[] {
  const keys = new Set<string>();
  let unknown = false;
  for (const arg of node.getArguments()) {
    let a: Node | undefined = arg;
    if (Node.isIdentifier(a)) {
      const init = sf.getVariableDeclaration(a.getText())?.getInitializer();
      if (init && Node.isObjectLiteralExpression(init)) a = init;
      else if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init) || Node.isArrayLiteralExpression(init) || Node.isStringLiteral(init))) continue;
    }
    if (Node.isObjectLiteralExpression(a)) {
      const r = dottedKeys(objNode(a), "", 1, keys);
      if (r.spread) unknown = true;
    } else if (Node.isIdentifier(a) || Node.isCallExpression(a) || Node.isPropertyAccessExpression(a) || Node.isElementAccessExpression(a) || Node.isSpreadElement(a) || Node.isConditionalExpression(a) || Node.isBinaryExpression(a) || Node.isAwaitExpression(a)) {
      unknown = true;
    }
  }
  if (unknown) keys.add("*");
  return [...keys].sort();
}
