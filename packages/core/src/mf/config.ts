import ts from "typescript";

/** One entry of a federation `shared` block. */
export interface SharedEntry {
  name: string;
  singleton?: boolean;
  strictVersion?: boolean;
  eager?: boolean;
  /** A semver range; undefined when absent or not statically known. */
  requiredVersion?: string;
  /** requiredVersion was derived at build time (e.g. `deps.react` from package.json): treated as "the app's own range". */
  requiredVersionAuto?: boolean;
}

export interface FederationConfig {
  file: string;
  name?: string;
  shared: SharedEntry[];
  /** expose key (`./Widget`) → module path as written. */
  exposes: Record<string, string>;
}

export interface FederationRead {
  configs: FederationConfig[];
  notes: string[];
}

/** Callee names that carry a federation config object. */
const FED_CALLEE = /(?:ModuleFederation|federation|withModuleFederation|NextFederation)/i;

const strOf = (n: ts.Node | undefined): string | undefined => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined);
const boolOf = (n: ts.Node | undefined): boolean | undefined => (n?.kind === ts.SyntaxKind.TrueKeyword ? true : n?.kind === ts.SyntaxKind.FalseKeyword ? false : undefined);

function propName(p: ts.ObjectLiteralElementLike): string | undefined {
  if (!("name" in p) || !p.name) return undefined;
  const n = p.name;
  return ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) ? n.text : undefined;
}

/** Read module federation settings from one config file. Never executes the file. */
export function readFederationConfig(file: string, text: string): { configs: FederationConfig[]; notes: string[] } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const notes: string[] = [];
  const configs: FederationConfig[] = [];
  const consts = new Map<string, ts.Expression>();
  sf.forEachChild(function collect(n) {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  });

  const unwrap = (e: ts.Expression | undefined): ts.Expression | undefined => {
    let cur = e;
    for (let i = 0; cur && i < 10; i++) {
      if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur) || ts.isNonNullExpression(cur)) cur = cur.expression;
      else if (ts.isIdentifier(cur) && consts.has(cur.text)) cur = consts.get(cur.text);
      else break;
    }
    return cur;
  };

  const version = (e: ts.Expression | undefined): { range?: string; auto?: boolean } => {
    const v = unwrap(e);
    if (!v) return {};
    const s = strOf(v);
    if (s !== undefined) return { range: s };
    if (v.kind === ts.SyntaxKind.FalseKeyword) return {};
    // deps.react, pkg.dependencies["react"], require("./package.json").dependencies.react
    if (ts.isPropertyAccessExpression(v) || ts.isElementAccessExpression(v)) return { auto: true };
    return {};
  };

  const entryFromObject = (name: string, obj: ts.ObjectLiteralExpression): SharedEntry => {
    const e: SharedEntry = { name };
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      switch (propName(p)) {
        case "singleton": e.singleton = boolOf(unwrap(p.initializer)); break;
        case "strictVersion": e.strictVersion = boolOf(unwrap(p.initializer)); break;
        case "eager": e.eager = boolOf(unwrap(p.initializer)); break;
        case "requiredVersion": { const v = version(p.initializer); if (v.range) e.requiredVersion = v.range; if (v.auto) e.requiredVersionAuto = true; break; }
      }
    }
    return e;
  };

  const readShared = (e: ts.Expression | undefined, into: SharedEntry[]) => {
    const v = unwrap(e);
    if (!v) return;
    if (ts.isArrayLiteralExpression(v)) {
      for (const el of v.elements) {
        const s = strOf(unwrap(el));
        const o = unwrap(el);
        if (s) into.push({ name: s });
        else if (o && ts.isObjectLiteralExpression(o)) readShared(o, into);
        else notes.push(`${file}: a \`shared\` array element could not be read statically.`);
      }
    } else if (ts.isObjectLiteralExpression(v)) {
      for (const p of v.properties) {
        if (ts.isSpreadAssignment(p)) { notes.push(`${file}: \`shared\` contains a spread (...${p.expression.getText(sf).slice(0, 30)}); those entries are not read.`); continue; }
        const name = propName(p);
        if (!name || !ts.isPropertyAssignment(p)) continue;
        const val = unwrap(p.initializer);
        if (val && ts.isObjectLiteralExpression(val)) into.push(entryFromObject(name, val));
        else { const r = version(p.initializer); into.push({ name, ...(r.range ? { requiredVersion: r.range } : {}), ...(r.auto ? { requiredVersionAuto: true } : {}) }); }
      }
    } else {
      notes.push(`${file}: \`shared\` is not a literal; set moduleFederation.shared in the config.`);
    }
  };

  const readExposes = (e: ts.Expression | undefined): Record<string, string> => {
    const v = unwrap(e);
    const out: Record<string, string> = {};
    if (!v || !ts.isObjectLiteralExpression(v)) return out;
    for (const p of v.properties) {
      const k = propName(p);
      if (k && ts.isPropertyAssignment(p)) {
        const target = strOf(unwrap(p.initializer)) ?? (() => { const o = unwrap(p.initializer); return o && ts.isObjectLiteralExpression(o) ? strOf(unwrap(o.properties.filter(ts.isPropertyAssignment).find((x) => propName(x) === "import")?.initializer)) : undefined; })();
        if (target) out[k] = target;
      }
    }
    return out;
  };

  const readObject = (obj: ts.ObjectLiteralExpression): FederationConfig | undefined => {
    const cfg: FederationConfig = { file, shared: [], exposes: {} };
    let any = false;
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue;
      switch (propName(p)) {
        case "name": cfg.name = strOf(unwrap(p.initializer)); any = true; break;
        case "shared": readShared(p.initializer, cfg.shared); any = true; break;
        case "exposes": cfg.exposes = readExposes(p.initializer); any = true; break;
        case "moduleFederation": { const o = unwrap(p.initializer); if (o && ts.isObjectLiteralExpression(o)) return readObject(o); break; }
      }
    }
    return any ? cfg : undefined;
  };

  const visit = (n: ts.Node) => {
    if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && FED_CALLEE.test(n.expression.getText(sf))) {
      const arg = unwrap(n.arguments?.[0]);
      if (arg && ts.isObjectLiteralExpression(arg)) {
        const cfg = readObject(arg);
        if (cfg) configs.push(cfg);
      } else if (arg) notes.push(`${file}: the federation options are not an object literal; set moduleFederation.shared in the config.`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { configs, notes };
}
