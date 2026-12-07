import type { ComponentDetector, PropInfo } from "@bumpscope/core";

/** Props that every Vue component accepts; they are not the library's API. */
const GLOBAL = /^(?:key|ref|ref_for|ref_key|class|style|onVnode\w*)$/;
const FROM_VUE = /[\\/]node_modules[\\/](?:@vue|vue)[\\/]/;

/**
 * A Vue 3 component export is an uppercase export whose type constructs an instance with `$props`
 * (`DefineComponent`, `defineComponent()` results, `.vue` shims) or a functional component
 * `(props: P) => VNode`. Props declared by Vue itself (`VNodeProps`, `AllowedComponentProps`) are dropped.
 * When Vue's types cannot be resolved the type is `any` and no props are invented.
 */
export const vueComponents: ComponentDetector = {
  detectProps({ ts, checker, symbol, type, name }) {
    const label = name === "default" ? symbol.getName() : name;
    if (!/^[A-Z]/.test(label) && label !== "default") return undefined;
    if (type.flags & ts.TypeFlags.Any) return undefined;

    let propsType: import("typescript").Type | undefined;
    const ctors = type.getConstructSignatures();
    const calls = type.getCallSignatures();
    if (ctors.length) {
      const p = ctors[0]!.getReturnType().getProperty("$props");
      if (!p) return undefined;
      propsType = checker.getTypeOfSymbol(p);
    } else if (calls.length) {
      const sig = calls[0]!;
      if (!/VNode|JSX\.Element/.test(checker.typeToString(sig.getReturnType()))) return undefined;
      const first = sig.getParameters()[0];
      if (!first) return [];
      propsType = checker.getTypeOfSymbol(first);
    } else return undefined;

    if (propsType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
    if (!(propsType.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return undefined;

    const props: PropInfo[] = [];
    for (const p of checker.getPropertiesOfType(propsType)) {
      const n = p.getName();
      if (GLOBAL.test(n)) continue;
      const decls = p.declarations ?? [];
      if (decls.length && decls.every((d) => FROM_VUE.test(d.getSourceFile().fileName))) continue;
      const optional = !!(p.flags & ts.SymbolFlags.Optional);
      let text = checker.typeToString(checker.getTypeOfSymbol(p), undefined, ts.TypeFormatFlags.NoTruncation);
      if (optional) text = text.replace(/\s*\|\s*undefined\b/g, "");
      props.push({ name: n, optional, type: text });
    }
    return props.sort((a, b) => a.name.localeCompare(b.name));
  },
};
