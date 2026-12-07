import type { ComponentDetector, PropInfo } from "@bumpscope/core";
import type ts from "typescript";

type TS = typeof ts;

/** Static members Angular's compiler (ngtsc/ngc) emits into library `.d.ts` files. */
const DEF_MEMBERS = new Set(["ɵcmp", "ɵdir", "ɵpipe"]);

interface Def {
  member: "ɵcmp" | "ɵdir" | "ɵpipe";
  cls: ts.ClassDeclaration;
  args: readonly ts.TypeNode[];
}

const nameText = (n: ts.PropertyName | undefined): string | undefined => {
  if (!n) return undefined;
  return "text" in n && typeof (n as { text?: unknown }).text === "string" ? (n as { text: string }).text : undefined;
};

function findDef(tsm: TS, symbol: ts.Symbol): Def | undefined {
  for (const decl of symbol.declarations ?? []) {
    if (!tsm.isClassDeclaration(decl)) continue;
    for (const m of decl.members) {
      if (!tsm.isPropertyDeclaration(m)) continue;
      const n = nameText(m.name);
      if (!n || !DEF_MEMBERS.has(n) || !m.type || !tsm.isTypeReferenceNode(m.type)) continue;
      return { member: n as Def["member"], cls: decl, args: m.type.typeArguments ?? [] };
    }
  }
  return undefined;
}

const stringLiteral = (tsm: TS, t: ts.TypeNode | undefined): string | undefined =>
  t && tsm.isLiteralTypeNode(t) && tsm.isStringLiteral(t.literal) ? t.literal.text : undefined;

/** Text of the declared type of a class member (property, setter parameter or getter return). */
function memberType(tsm: TS, cls: ts.ClassDeclaration, name: string): string {
  for (const m of cls.members) {
    if (nameText(m.name as ts.PropertyName) !== name) continue;
    if (tsm.isPropertyDeclaration(m) && m.type) return m.type.getText().replace(/\s+/g, " ");
    if (tsm.isSetAccessorDeclaration(m)) return m.parameters[0]?.type?.getText().replace(/\s+/g, " ") ?? "unknown";
    if (tsm.isGetAccessorDeclaration(m) && m.type) return m.type.getText().replace(/\s+/g, " ");
  }
  return "unknown";
}

interface InputDef { key: string; alias: string; required: boolean }

/** `{ "size": { "alias": "size"; "required": false; }; }` (Angular 16+) or `{ "size": "size" }` (older). */
function readMap(tsm: TS, t: ts.TypeNode | undefined): InputDef[] {
  if (!t || !tsm.isTypeLiteralNode(t)) return [];
  const out: InputDef[] = [];
  for (const m of t.members) {
    if (!tsm.isPropertySignature(m)) continue;
    const key = nameText(m.name);
    if (!key) continue;
    const plain = stringLiteral(tsm, m.type);
    if (plain !== undefined) { out.push({ key, alias: plain, required: false }); continue; }
    let alias = key, required = false;
    if (m.type && tsm.isTypeLiteralNode(m.type)) {
      for (const f of m.type.members) {
        if (!tsm.isPropertySignature(f)) continue;
        const fname = nameText(f.name);
        if (fname === "alias") alias = stringLiteral(tsm, f.type) ?? alias;
        if (fname === "required" && f.type && tsm.isLiteralTypeNode(f.type)) required = f.type.literal.kind === tsm.SyntaxKind.TrueKeyword;
      }
    }
    out.push({ key, alias, required });
  }
  return out;
}

/**
 * Angular libraries ship `static ɵcmp: i0.ɵɵComponentDeclaration<Cls, "selector", exportAs, inputs, outputs, ...>`
 * (and `ɵdir`, `ɵpipe`). The type arguments are read syntactically, so this works even when `@angular/core`
 * itself cannot be resolved from the tarball. Inputs are props (public alias); outputs are props named `(alias)`.
 */
export const angularComponents: ComponentDetector = {
  detectProps({ ts: tsm, symbol }) {
    const def = findDef(tsm, symbol);
    if (!def) return undefined;
    if (def.member === "ɵpipe") {
      const transform = def.cls.members.find((m) => tsm.isMethodDeclaration(m) && nameText(m.name) === "transform");
      const text = transform && tsm.isMethodDeclaration(transform) ? `(${transform.parameters.map((p) => p.type?.getText() ?? "any").join(", ")}) => ${transform.type?.getText() ?? "unknown"}`.replace(/\s+/g, " ") : "unknown";
      return [{ name: "transform", optional: true, type: text }];
    }
    const props: PropInfo[] = [];
    for (const i of readMap(tsm, def.args[3])) props.push({ name: i.alias, optional: !i.required, type: memberType(tsm, def.cls, i.key) });
    for (const o of readMap(tsm, def.args[4])) props.push({ name: `(${o.alias})`, optional: true, type: memberType(tsm, def.cls, o.key) });
    return props;
  },

  selector({ ts: tsm, symbol }) {
    const def = findDef(tsm, symbol);
    if (!def) return undefined;
    const sel = stringLiteral(tsm, def.args[1]);
    if (sel === undefined) return undefined;
    return def.member === "ɵpipe" ? `|${sel}` : sel;
  },
};
