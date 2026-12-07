import path from "node:path";
import ts from "typescript";
import type { ComponentDetector, PropInfo } from "../adapter";
import type { ApiChange } from "../types";
import type { Entry } from "./entries";

export interface SymInfo {
  kind: "component" | "function" | "class" | "value" | "type";
  /** Normalized signature (parameter names stripped); absent for components and types. */
  signature?: string;
  /** The individual (sorted) call or construct signatures, so overloads can be compared one by one. */
  overloads?: string[];
  props?: PropInfo[];
  /** Keys of object-typed parameters of a function / constructor (merged over overloads), as dotted paths. */
  options?: PropInfo[];
  selector?: string;
  deprecated: boolean;
}
/** entry name → exported symbol name → info */
export type ApiSurface = Map<string, Map<string, SymInfo>>;

const FLAGS = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
/** Long overload lists are unreadable in reports; the full text is only needed to decide equality. */
const clip = (s: string, max = 220) => (s.length > max ? `${s.slice(0, max - 1)}… (+${s.length - max + 1} chars)` : s);

function signatureString(checker: ts.TypeChecker, sig: ts.Signature): string {
  const params = sig.getParameters().map((p) => {
    const decl = p.valueDeclaration;
    const isParam = !!decl && ts.isParameter(decl);
    const optional = isParam && (!!decl.questionToken || !!decl.initializer);
    const rest = isParam && !!decl.dotDotDotToken;
    return `${rest ? "..." : ""}${norm(checker.typeToString(checker.getTypeOfSymbol(p), undefined, FLAGS))}${optional ? "?" : ""}`;
  });
  const tp = sig.typeParameters?.length ? `<${sig.typeParameters.length}>` : "";
  return `${tp}(${params.join(", ")}) => ${norm(checker.typeToString(sig.getReturnType(), undefined, FLAGS))}`;
}

const LIB_FILE = /(?:^|\/)lib(?:\.[\w.-]+)?\.d\.ts$/;
const MAX_OPTION_DEPTH = 3;
const MAX_OPTIONS = 400;

/** Plain object-like types inside `t` (unions and type-parameter constraints expanded; arrays, functions, lib types and primitives skipped). */
function objectTypes(checker: ts.TypeChecker, t: ts.Type, depth = 0): ts.Type[] {
  if (depth > 4) return [];
  if (t.flags & ts.TypeFlags.TypeParameter) {
    const c = checker.getBaseConstraintOfType(t);
    return c && c !== t ? objectTypes(checker, c, depth + 1) : [];
  }
  if (t.isUnion()) return t.types.flatMap((u) => objectTypes(checker, u, depth + 1));
  if (!(t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return [];
  if (t.getCallSignatures().length || t.getConstructSignatures().length) return [];
  // Arrays and tuples, and class instances (services such as QueryClient), are not options objects.
  if (checker.getIndexTypeOfType(t, ts.IndexKind.Number)) return [];
  const parts = t.isIntersection() ? t.types : [t];
  if (parts.some((x) => x.symbol && x.symbol.flags & ts.SymbolFlags.Class)) return [];
  const props = checker.getPropertiesOfType(t);
  const methods = props.filter((p) => p.flags & ts.SymbolFlags.Method).length;
  if (methods > 3 && methods * 2 > props.length) return []; // service-like interface
  const syms = t.isIntersection() ? t.types.map((x) => x.symbol) : [t.symbol];
  if (syms.some((s) => s?.declarations?.some((d) => LIB_FILE.test(d.getSourceFile().fileName)))) return [];
  return [t];
}

/** Properties of the object-typed parameters of the given signatures, with nested object properties as `a.b.c` paths. */
function optionProps(checker: ts.TypeChecker, sigs: readonly ts.Signature[]): PropInfo[] | undefined {
  const out = new Map<string, PropInfo>();
  let overflow = false;
  const walk = (obj: ts.Type, prefix: string, depth: number, seen: Set<ts.Type>) => {
    for (const p of checker.getPropertiesOfType(obj)) {
      if (/^(?:#|_)/.test(p.getName())) continue; // private / internal members
      if (out.size > MAX_OPTIONS) { overflow = true; return; }
      const name = prefix + p.getName();
      const optional = !!(p.flags & ts.SymbolFlags.Optional);
      const pt = checker.getTypeOfSymbol(p);
      let text = norm(checker.typeToString(pt, undefined, FLAGS));
      if (optional) text = text.replace(/\s*\|\s*undefined\b/g, "");
      const prev = out.get(name);
      out.set(name, prev ? { ...prev, optional: prev.optional || optional } : { name, optional, type: text });
      if (depth < MAX_OPTION_DEPTH) {
        for (const child of objectTypes(checker, pt)) {
          if (seen.has(child)) continue;
          walk(child, `${name}.`, depth + 1, new Set([...seen, child]));
        }
      }
    }
  };
  for (const sig of sigs) {
    for (const param of sig.getParameters()) {
      for (const obj of objectTypes(checker, checker.getTypeOfSymbol(param))) walk(obj, "", 1, new Set([obj]));
    }
  }
  if (overflow) return undefined; // not an options object (a big DOM-like type): do not invent evidence
  return out.size ? [...out.values()].sort((a, b) => a.name.localeCompare(b.name)) : undefined;
}

function describeSymbol(checker: ts.TypeChecker, sym: ts.Symbol, name: string, detector?: ComponentDetector): SymInfo {
  const resolved = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
  const decl = resolved.valueDeclaration ?? resolved.declarations?.[0];
  const deprecated = resolved.getJsDocTags(checker).some((t) => t.name === "deprecated");
  const isValue = !!(resolved.flags & ts.SymbolFlags.Value);
  if (!isValue || !decl) return { kind: "type", deprecated };

  const type = checker.getTypeOfSymbolAtLocation(resolved, decl);
  const props = detector?.detectProps({ ts, checker, symbol: resolved, type, name });
  if (props) {
    const selector = detector?.selector?.({ ts, checker, symbol: resolved, name });
    return { kind: "component", props: props.sort((a, b) => a.name.localeCompare(b.name)), deprecated, ...(selector ? { selector } : {}) };
  }

  const callSigs = type.getCallSignatures();
  const ctorSigs = type.getConstructSignatures();
  const calls = callSigs.map((s) => signatureString(checker, s)).sort();
  const ctors = ctorSigs.map((s) => signatureString(checker, s)).sort();
  if (ctors.length) {
    const options = optionProps(checker, ctorSigs);
    return { kind: "class", signature: `new ${ctors.join(" & ")}`, overloads: ctors, deprecated, ...(options ? { options } : {}) };
  }
  if (calls.length) {
    const options = optionProps(checker, callSigs);
    return { kind: "function", signature: calls.join(" & "), overloads: calls, deprecated, ...(options ? { options } : {}) };
  }
  return { kind: "value", signature: norm(checker.typeToString(type, undefined, FLAGS)), deprecated };
}

export interface DescribeOptions {
  detector?: ComponentDetector;
  /** Project root; used to resolve peer types (e.g. `@types/react`) that a tarball does not contain. */
  projectRoot?: string;
  /** This version's own runtime dependencies (name → extracted dir), so re-exported types resolve to the matching version, not the installed one. */
  deps?: Map<string, string>;
}

/** Build the exported-symbol surface for each entry (one Program for all entries of a version). */
export function describeApi(entries: Entry[], opts: DescribeOptions = {}): ApiSurface {
  const surface: ApiSurface = new Map();
  if (!entries.length) return surface;
  const nm = opts.projectRoot ? path.join(opts.projectRoot, "node_modules").replace(/\\/g, "/") : undefined;
  const depPaths: Record<string, string[]> = {};
  for (const [name, dir] of opts.deps ?? []) {
    const d = dir.replace(/\\/g, "/");
    depPaths[name] = [d];
    depPaths[`${name}/*`] = [`${d}/*`];
  }
  const program = ts.createProgram({
    rootNames: entries.map((e) => e.file),
    options: {
      noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, jsx: ts.JsxEmit.Preserve, types: [], allowJs: false,
      ...(nm || opts.deps?.size ? { baseUrl: "/", paths: { ...depPaths, ...(nm ? { "*": [`${nm}/*`, `${nm}/@types/*`] } : {}) } } : {}),
    },
  });
  const checker = program.getTypeChecker();
  for (const { entry, file } of entries) {
    const sf = program.getSourceFile(file);
    const mod = sf && checker.getSymbolAtLocation(sf);
    if (!mod) { surface.set(entry, new Map()); continue; }
    const symbols = new Map<string, SymInfo>();
    for (const sym of checker.getExportsOfModule(mod)) {
      const name = sym.getName();
      try { symbols.set(name, describeSymbol(checker, sym, name, opts.detector)); } catch { /* unresolved symbol: skip */ }
    }
    surface.set(entry, symbols);
  }
  return surface;
}

function propsDiff(before: PropInfo[], after: PropInfo[]) {
  const b = new Map(before.map((p) => [p.name, p]));
  const a = new Map(after.map((p) => [p.name, p]));
  const removed = [...b.keys()].filter((n) => !a.has(n)).sort();
  const madeRequired = [
    ...[...a.values()].filter((p) => !p.optional && (!b.has(p.name) || b.get(p.name)!.optional)).map((p) => p.name),
  ].sort();
  const typeChanged = [...a.values()].filter((p) => b.has(p.name) && norm(b.get(p.name)!.type) !== norm(p.type)).map((p) => p.name).sort();
  return { removed, madeRequired, typeChanged };
}

export function diffApi(pkg: string, before: ApiSurface, after: ApiSurface): ApiChange[] {
  const out: ApiChange[] = [];
  for (const [entry, bsyms] of [...before].sort((x, y) => x[0].localeCompare(y[0]))) {
    const asyms = after.get(entry);
    if (!asyms) {
      out.push({ package: pkg, entry, symbol: "*", kind: "removed", detail: `entry point ${entry} is no longer available` });
      continue;
    }
    for (const [symbol, b] of [...bsyms].sort((x, y) => x[0].localeCompare(y[0]))) {
      const a = asyms.get(symbol);
      const base = { package: pkg, entry, symbol, ...((b.selector ?? a?.selector) ? { selector: (b.selector ?? a?.selector)! } : {}) };
      if (!a) { out.push({ ...base, kind: "removed", detail: `export ${symbol} was removed` }); continue; }
      if (a.deprecated && !b.deprecated) out.push({ ...base, kind: "deprecated", detail: `${symbol} is now marked @deprecated` });

      // Options objects of functions, hooks and constructors: removed / newly required / retyped keys.
      if ((b.kind === "function" || b.kind === "class") && b.kind === a.kind && b.options && a.options) {
        const p = propsDiff(b.options, a.options);
        // A removed parent path implies its children are gone too; report the parent only.
        p.removed = p.removed.filter((n) => !p.removed.some((o) => n.startsWith(`${o}.`)));
        p.madeRequired = p.madeRequired.filter((n) => !n.includes(".") || a.options!.some((o) => o.name === n.slice(0, n.lastIndexOf(".")) && !o.optional));
        if (p.removed.length || p.madeRequired.length || p.typeChanged.length) {
          const parts = [
            p.removed.length && `removed options: ${p.removed.join(", ")}`,
            p.madeRequired.length && `required options (new or made required): ${p.madeRequired.join(", ")}`,
            p.typeChanged.length && `option types changed: ${p.typeChanged.join(", ")}`,
          ].filter(Boolean);
          const kind: ApiChange["kind"] = !p.removed.length && !p.typeChanged.length ? "made-required" : !p.removed.length && !p.madeRequired.length ? "type-narrowed" : "signature-changed";
          out.push({ ...base, kind, detail: `${symbol}(…): ${clip(parts.join("; "), 400)}`, props: p, options: true });
        }
      }

      if (b.kind === "component" && a.kind === "component") {
        const p = propsDiff(b.props ?? [], a.props ?? []);
        if (p.removed.length || p.madeRequired.length || p.typeChanged.length) {
          const parts = [
            p.removed.length && `removed props: ${p.removed.join(", ")}`,
            p.madeRequired.length && `required props (new or made required): ${p.madeRequired.join(", ")}`,
            p.typeChanged.length && `prop types changed: ${p.typeChanged.join(", ")}`,
          ].filter(Boolean);
          const kind: ApiChange["kind"] = !p.removed.length && !p.typeChanged.length ? "made-required" : !p.removed.length && !p.madeRequired.length ? "type-narrowed" : "signature-changed";
          out.push({ ...base, kind, detail: `${symbol}: ${parts.join("; ")}`, props: p });
        }
      } else if ((b.kind === "component" && a.kind === "function") || (b.kind === "function" && a.kind === "component")) {
        // Recognised as a component on one side only: a detection difference (e.g. unresolved JSX types), not an API change.
        continue;
      } else if (b.kind !== a.kind || b.signature !== a.signature) {
        const bs = b.kind === "component" ? "component" : b.signature ?? b.kind;
        const as = a.kind === "component" ? "component" : a.signature ?? a.kind;
        const bo = b.overloads, ao = a.overloads;
        if (bs !== as && bo && ao && b.kind === a.kind) {
          const gone = bo.filter((o) => !ao.includes(o));
          const fresh = ao.filter((o) => !bo.includes(o));
          // Only overloads were added: callers keep working. Only overloads were removed: the rest is unchanged, so the break depends on which overload a call used.
          if (!gone.length && fresh.length) continue;
          if (gone.length && !fresh.length) {
            out.push({ ...base, kind: "overload-removed", detail: `${symbol}: ${gone.length} of ${bo.length} overload(s) removed: ${gone.map((g) => clip(g, 160)).join(" | ")}` });
            continue;
          }
        }
        if (bs !== as) out.push({ ...base, kind: symbol === "default" ? "default-export-changed" : "signature-changed", detail: `${symbol}: ${clip(bs)}  →  ${clip(as)}` });
      }
    }
  }
  return out;
}
