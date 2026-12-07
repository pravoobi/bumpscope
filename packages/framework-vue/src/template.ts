import type { UsageSite } from "@bumpscope/core";
import { NODE, TAG_COMPONENT, type Sfc, type TNode, type TProp } from "./sfc";
import type { Binding } from "./usage";

export const camelize = (s: string) => s.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());
export const pascal = (s: string) => { const c = camelize(s); return c.charAt(0).toUpperCase() + c.slice(1); };

const BUILTIN = /^(?:component|transition|transition-group|transitiongroup|keep-alive|keepalive|teleport|suspense|slot|template|router-view|routerview|router-link|routerlink|nuxt-link|nuxtlink|nuxt-page|nuxtpage|nuxt-layout|nuxtlayout|client-only|clientonly)$/i;
/** Attributes every element takes; they say nothing about a component's own props. */
const COMMON = new Set(["class", "style", "key", "ref", "is"]);

/** Prop names an element passes: attributes, `:x`, `v-model[:x]` (`modelValue` by default), `@event` as `onEvent`, and `*` for `v-bind="obj"` / `v-on="obj"`. */
export function propsOf(props: TProp[] = []): string[] {
  const out = new Set<string>();
  for (const p of props) {
    if (p.type === NODE.ATTRIBUTE) { if (!COMMON.has(p.name)) out.add(camelize(p.name)); continue; }
    const arg = p.arg;
    if (p.name === "bind") {
      if (!arg) out.add("*");
      else if (!arg.isStatic) out.add("*");
      else if (!COMMON.has(arg.content)) out.add(camelize(arg.content));
    } else if (p.name === "model") {
      out.add(arg ? (arg.isStatic ? camelize(arg.content) : "*") : "modelValue");
    } else if (p.name === "on") {
      if (!arg || !arg.isStatic) out.add("*");
      else out.add("on" + arg.content.charAt(0).toUpperCase() + camelize(arg.content.slice(1)));
    }
  }
  return [...out].sort();
}

export interface TemplateScan {
  /** Components bound to an import of a wanted package. */
  bound: UsageSite[];
  /** Components with no binding in the file: registered globally, auto-imported or local; resolved later by name. */
  unbound: { tag: string; line: number; column: number; props: string[] }[];
  /** Calls of imported functions inside template expressions. */
  calls: UsageSite[];
}

/** Resolve `<tag>`: as written, PascalCase or camelCase (all are valid in `<script setup>`); `NS.Comp` through a namespace import. */
export function bindingFor(tag: string, bindings: Map<string, Binding>): { b: Binding; symbol: string } | undefined {
  const dot = tag.indexOf(".");
  if (dot > 0) {
    const b = bindings.get(tag.slice(0, dot));
    if (!b) return undefined;
    return { b, symbol: b.ns ? tag.slice(dot + 1).split(".")[0]! : b.symbol };
  }
  for (const name of [tag, pascal(tag), camelize(tag)]) {
    const b = bindings.get(name);
    if (b && !b.ns) return { b, symbol: b.symbol };
  }
  return undefined;
}

export function scanTemplate(sfc: Sfc, file: string, bindings: Map<string, Binding>, wantUnbound: boolean): TemplateScan {
  const out: TemplateScan = { bound: [], unbound: [], calls: [] };
  if (!sfc.template) return out;
  const callRes = [...bindings].filter(([, b]) => !(b.symbol === "default")).map(([name, b]) => ({ name, b, re: new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}\\s*\\(`) }));
  const expr = (text: string | undefined, node: TNode) => {
    if (!text || !callRes.length) return;
    for (const c of callRes) {
      if (!c.re.test(text)) continue;
      out.calls.push({ package: c.b.pkg, symbol: c.b.symbol, entry: c.b.entry, file, line: node.loc.start.line, column: node.loc.start.column, kind: "call" });
    }
  };
  const walk = (n: TNode) => {
    if (n.type === NODE.INTERPOLATION) expr(typeof n.content === "object" ? n.content?.content : undefined, n);
    if (n.type === NODE.ELEMENT && n.tag) {
      for (const p of n.props ?? []) if (p.type === NODE.DIRECTIVE) expr(p.exp?.content, n);
      const isComponent = n.tagType === TAG_COMPONENT && !BUILTIN.test(n.tag);
      const dynamic = n.tag === "component" ? (n.props ?? []).find((p) => p.type === NODE.DIRECTIVE && p.name === "bind" && p.arg?.content === "is")?.exp?.content?.trim() : undefined;
      const target = dynamic && /^[A-Za-z_$][\w$]*$/.test(dynamic) ? dynamic : isComponent ? n.tag : undefined;
      if (target) {
        const props = propsOf(n.props);
        const r = bindingFor(target, bindings);
        if (r) out.bound.push({ package: r.b.pkg, symbol: r.symbol, entry: r.b.entry, file, line: n.loc.start.line, column: n.loc.start.column, kind: "template-element", propsUsed: props });
        else if (wantUnbound && isComponent) out.unbound.push({ tag: n.tag, line: n.loc.start.line, column: n.loc.start.column, props });
      }
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(sfc.template);
  return out;
}
