import type { ComponentDetector, PropInfo } from "@bumpscope/core";

const JSXISH = /Element|ReactNode|ReactPortal|ExoticComponent|Component|JSX|^any$/;

/**
 * A React component is an uppercase export that is callable with a props object and returns JSX-ish,
 * or a class whose instances have `props`. When React's types cannot be resolved the whole
 * type is `any`; those exports are not treated as components (no props evidence is invented).
 */
export const reactComponents: ComponentDetector = {
  detectProps({ ts, checker, symbol, type, name }) {
    const label = name === "default" ? symbol.getName() : name;
    if (!/^[A-Z]/.test(label) && label !== "default") return undefined;
    if (type.flags & ts.TypeFlags.Any) return undefined;

    let propsType: import("typescript").Type | undefined;
    const ctors = type.getConstructSignatures();
    const calls = type.getCallSignatures();
    if (ctors.length) {
      const p = ctors[0]!.getReturnType().getProperty("props");
      if (!p) return undefined;
      propsType = checker.getTypeOfSymbol(p);
    } else if (calls.length) {
      const sig = calls[0]!;
      if (!JSXISH.test(checker.typeToString(sig.getReturnType()))) return undefined;
      const first = sig.getParameters()[0];
      if (!first) return [];
      propsType = checker.getTypeOfSymbol(first);
    } else return undefined;

    if (propsType.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return undefined;
    if (!(propsType.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))) return undefined;

    const props: PropInfo[] = [];
    for (const p of checker.getPropertiesOfType(propsType)) {
      if (p.getName() === "key") continue;
      const optional = !!(p.flags & ts.SymbolFlags.Optional);
      let text = checker.typeToString(checker.getTypeOfSymbol(p), undefined, ts.TypeFormatFlags.NoTruncation);
      // Optionality is tracked separately; `| undefined` must not make a made-required prop look like a type change.
      if (optional) text = text.replace(/\s*\|\s*undefined\b/g, "");
      props.push({ name: p.getName(), optional, type: text });
    }
    return props;
  },
};
