export interface SelectorAlt {
  element?: string;
  attrs: string[];
  /** `|name` selectors are pipes. */
  pipe?: string;
}

/** `ui-button, a[ui-button]:not(.x), [uiTooltip]` → alternatives. Class selectors are ignored (not detectable as usage). */
export function parseSelector(selector: string): SelectorAlt[] {
  if (selector.startsWith("|")) return [{ attrs: [], pipe: selector.slice(1) }];
  const alts: SelectorAlt[] = [];
  for (const raw of selector.split(",")) {
    const part = raw.replace(/:not\([^)]*\)/g, "").trim();
    if (!part) continue;
    const alt: SelectorAlt = { attrs: [] };
    const el = /^[a-zA-Z][\w-]*/.exec(part);
    if (el) alt.element = el[0];
    for (const m of part.matchAll(/\[([^\]=~|^$*\s]+)/g)) alt.attrs.push(m[1]!);
    if (alt.element || alt.attrs.length) alts.push(alt);
  }
  return alts;
}

export type SiteKind = "element" | "attr" | "pipe";

/** Does a template site (element name, attribute name or pipe name) match one of the selector's alternatives? */
export function selectorMatches(alts: SelectorAlt[], kind: SiteKind, name: string): boolean {
  for (const a of alts) {
    if (kind === "pipe" && a.pipe === name) return true;
    if (kind === "element" && a.element === name && !a.attrs.length) return true;
    if (kind === "attr" && a.attrs.includes(name)) return true;
  }
  return false;
}
