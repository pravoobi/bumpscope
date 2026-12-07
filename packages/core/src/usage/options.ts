/**
 * Dotted key paths of an object literal (`{ a: { b: 1 } }` → `a`, `a.b`), shared by the framework adapters.
 * Works on any syntax tree through a small structural interface, so core does not depend on ts-morph.
 */
export interface ObjNode {
  /** Keys of the literal's own properties and the literal their value is, when it is one. */
  entries(): { key: string; value?: ObjNode }[] | "unknown";
}

const MAX_DEPTH = 3;

export function dottedKeys(obj: ObjNode, prefix = "", depth = 1, out = new Set<string>()): { keys: Set<string>; spread: boolean } {
  let spread = false;
  const entries = obj.entries();
  if (entries === "unknown") return { keys: out, spread: true };
  for (const e of entries) {
    if (e.key === "*") { spread = true; continue; }
    out.add(prefix + e.key);
    if (e.value && depth < MAX_DEPTH) {
      const r = dottedKeys(e.value, `${prefix}${e.key}.`, depth + 1, out);
      if (r.spread) out.add(`${prefix}${e.key}.*`);
    }
  }
  return { keys: out, spread };
}
