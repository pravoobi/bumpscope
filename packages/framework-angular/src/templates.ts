import type * as C from "@angular/compiler";
import type { SiteKind } from "./selectors";

export interface TemplateSite {
  kind: SiteKind;
  name: string;
  /** 0-based line / column within the template text. */
  line: number;
  col: number;
  /** Attribute / input / `(output)` names on the same element (elements and attributes), `transform` for pipes. */
  props: string[];
}

export interface TemplateScan {
  sites: TemplateSite[];
  /** Element and attribute names used, for linking to local components. */
  errors: number;
}

/** The Angular compiler is large; it is only loaded when a template is scanned. */
export async function createScanner(): Promise<(text: string, url: string) => TemplateScan> {
  const c = await import("@angular/compiler");
  class PipeCollector extends c.RecursiveAstVisitor {
    names: string[] = [];
    override visitPipe(ast: C.BindingPipe, context: unknown): void {
      this.names.push(ast.name);
      super.visitPipe(ast, context);
    }
  }

  const SKIP_ATTR = /^(?:class|style|id|#.*)$/;

  class Collector extends c.TmplAstRecursiveVisitor {
    sites: TemplateSite[] = [];

    private pipes(ast: C.AST | undefined, line: number, col: number): void {
      if (!ast) return;
      const p = new PipeCollector();
      const root = ast instanceof c.ASTWithSource ? ast.ast : ast;
      try { root.visit(p); } catch { /* unsupported expression node */ }
      for (const name of p.names) this.sites.push({ kind: "pipe", name, line, col, props: ["transform"] });
    }

    private props(el: { attributes: C.TmplAstTextAttribute[]; inputs: C.TmplAstBoundAttribute[]; outputs: C.TmplAstBoundEvent[] }, templateAttrs: (C.TmplAstTextAttribute | C.TmplAstBoundAttribute)[] = []): string[] {
      const out = new Set<string>();
      for (const a of el.attributes) out.add(a.name);
      for (const a of el.inputs) if (a.type === c.BindingType.Property || a.type === c.BindingType.TwoWay) out.add(a.name);
      for (const o of el.outputs) out.add(`(${o.name})`);
      for (const a of templateAttrs) out.add(a.name);
      return [...out].sort();
    }

    private element(name: string, el: Parameters<Collector["props"]>[0], templateAttrs: (C.TmplAstTextAttribute | C.TmplAstBoundAttribute)[], line: number, col: number): void {
      const props = this.props(el, templateAttrs);
      if (name && !name.startsWith(":") && name !== "ng-template" && name !== "ng-container" && name !== "ng-content") this.sites.push({ kind: "element", name, line, col, props });
      for (const p of props) if (!p.startsWith("(") && !SKIP_ATTR.test(p)) this.sites.push({ kind: "attr", name: p, line, col, props });
      for (const o of el.outputs) this.pipes(o.handler, line, col);
      for (const i of el.inputs) this.pipes(i.value, line, col);
    }

    override visitElement(e: C.TmplAstElement): void {
      this.element(e.name, e, [], e.sourceSpan.start.line, e.sourceSpan.start.col);
      super.visitElement(e);
    }

    override visitTemplate(t: C.TmplAstTemplate): void {
      // `*uiRepeat="n"` desugars to a template whose templateAttrs carry the directive selector; the element itself follows as a child.
      const { line, col } = t.sourceSpan.start;
      if (t.tagName === "ng-template" || t.templateAttrs.length) this.element("", t, t.templateAttrs, line, col);
      for (const a of t.templateAttrs) if (a instanceof c.TmplAstBoundAttribute) this.pipes(a.value, line, col);
      super.visitTemplate(t);
    }

    override visitBoundText(t: C.TmplAstBoundText): void {
      this.pipes(t.value, t.sourceSpan.start.line, t.sourceSpan.start.col);
      super.visitBoundText(t);
    }

    override visitIfBlockBranch(b: C.TmplAstIfBlockBranch): void {
      this.pipes(b.expression ?? undefined, b.sourceSpan.start.line, b.sourceSpan.start.col);
      super.visitIfBlockBranch(b);
    }

    override visitForLoopBlock(b: C.TmplAstForLoopBlock): void {
      this.pipes(b.expression, b.sourceSpan.start.line, b.sourceSpan.start.col);
      super.visitForLoopBlock(b);
    }

    override visitSwitchBlock(b: C.TmplAstSwitchBlock): void {
      this.pipes(b.expression, b.sourceSpan.start.line, b.sourceSpan.start.col);
      super.visitSwitchBlock(b);
    }

    override visitSwitchBlockCase(b: C.TmplAstSwitchBlockCase): void {
      this.pipes(b.expression ?? undefined, b.sourceSpan.start.line, b.sourceSpan.start.col);
      super.visitSwitchBlockCase(b);
    }
  }


  return (text, url) => {
    let parsed: C.ParsedTemplate;
    try {
      parsed = c.parseTemplate(text, url, { preserveWhitespaces: false });
    } catch {
      return { sites: [], errors: 1 };
    }
    const v = new Collector();
    try { c.tmplAstVisitAll(v, parsed.nodes); } catch { return { sites: v.sites, errors: 1 }; }
    return { sites: v.sites, errors: parsed.errors?.length ?? 0 };
  };
}
