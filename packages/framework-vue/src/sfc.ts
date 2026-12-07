/** Minimal shape of the compiler's template AST nodes (the compiler is loaded lazily and typed at this boundary only). */
export interface TNode {
  type: number;
  tag?: string;
  tagType?: number;
  props?: TProp[];
  children?: TNode[];
  /** Interpolation: an expression node. */
  content?: { content?: string } | string;
  loc: { start: { line: number; column: number } };
}
export interface TProp {
  type: number; // 6 attribute, 7 directive
  name: string;
  arg?: { content: string; isStatic: boolean };
  exp?: { content: string };
}
export const NODE = { ROOT: 0, ELEMENT: 1, INTERPOLATION: 5, ATTRIBUTE: 6, DIRECTIVE: 7 } as const;
export const TAG_COMPONENT = 1;

export interface Sfc {
  /** Script blocks laid out at their original line numbers, so a TypeScript line is a line of the .vue file. */
  script: string;
  template?: TNode;
  /** `<script src>` / `<style src>` targets. */
  srcs: string[];
  errors: number;
}

type Compiler = typeof import("@vue/compiler-sfc");
let cached: Promise<Compiler> | undefined;
export const loadCompiler = (): Promise<Compiler> => (cached ??= import("@vue/compiler-sfc"));

export function parseSfc(compiler: Compiler, file: string, text: string): Sfc {
  const { descriptor, errors } = compiler.parse(text, { filename: file });
  const blocks = [descriptor.script, descriptor.scriptSetup].filter((b): b is NonNullable<typeof b> => !!b && !b.src).sort((a, b) => a.loc.start.line - b.loc.start.line);
  let script = "";
  let lines = 0;
  for (const b of blocks) {
    const pad = Math.max(0, b.loc.start.line - 1 - lines);
    script += "\n".repeat(pad) + b.content + "\n";
    lines += pad + b.content.split("\n").length;
  }
  const srcs = [descriptor.script?.src, descriptor.scriptSetup?.src, ...descriptor.styles.map((s) => s.src)].filter((s): s is string => !!s);
  return { script, template: descriptor.template?.ast as unknown as TNode | undefined, srcs, errors: errors.length };
}
