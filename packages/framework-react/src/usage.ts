import { Node, SyntaxKind, type CallExpression, type NewExpression, type ObjectLiteralExpression, type SourceFile } from "ts-morph";
import { dottedKeys, packageOfSpecifier, type ObjNode, type UsageSite } from "@bumpscope/core";

type Binding = { pkg: string; entry: string; symbol: string; ns: boolean };

const CSS = /\.(?:css|scss|sass|less)$/;

/** Collect import bindings of the wanted packages in one file and every use of them. */
export function findUsagesInFile(sf: SourceFile, file: string, packages: Set<string>): UsageSite[] {
  const sites: UsageSite[] = [];
  const bindings = new Map<string, Binding>();
  const at = (node: Node) => sf.getLineAndColumnAtPos(node.getStart());
  const push = (b: { pkg: string; entry: string }, symbol: string, kind: UsageSite["kind"], node: Node, propsUsed?: string[]) => {
    const { line, column } = at(node);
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

  // Resolve `X` or `NS.X` / `X.Sub` to a binding + imported symbol.
  const resolveRef = (expr: Node): { b: Binding; symbol: string } | undefined => {
    if (Node.isIdentifier(expr)) {
      const b = bindings.get(expr.getText());
      return b && !b.ns ? { b, symbol: b.symbol } : undefined;
    }
    if (Node.isPropertyAccessExpression(expr)) {
      const root = expr.getExpression();
      if (Node.isIdentifier(root)) {
        const b = bindings.get(root.getText());
        if (!b) return undefined;
        return { b, symbol: b.ns ? expr.getName() : b.symbol }; // UI.Button → Button; Form.Item → Form
      }
    }
    return undefined;
  };

  sf.forEachDescendant((node) => {
    if (Node.isJsxOpeningElement(node) || Node.isJsxSelfClosingElement(node)) {
      const r = resolveRef(node.getTagNameNode());
      if (!r) return;
      const props = new Set<string>();
      for (const attr of node.getAttributes()) {
        if (Node.isJsxAttribute(attr)) props.add(attr.getNameNode().getText());
        else props.add("*");
      }
      if (Node.isJsxOpeningElement(node)) {
        const parent = node.getParent();
        if (Node.isJsxElement(parent) && parent.getJsxChildren().some((c) => !Node.isJsxText(c) || c.getText().trim())) props.add("children");
      }
      push(r.b, r.symbol, "jsx", node, [...props].sort());
    } else if (Node.isCallExpression(node)) {
      const r = resolveRef(node.getExpression());
      if (!r) return;
      const callee = node.getExpression();
      const calledName = Node.isPropertyAccessExpression(callee) ? callee.getName() : r.symbol;
      push(r.b, r.symbol, /^use[A-Z0-9]/.test(calledName) ? "hook-call" : "call", node, optionKeys(node, sf));
    } else if (Node.isNewExpression(node)) {
      const r = resolveRef(node.getExpression());
      if (r) push(r.b, r.symbol, "new", node, optionKeys(node, sf));
    }
  });
  return sites;
}

export { SyntaxKind };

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
