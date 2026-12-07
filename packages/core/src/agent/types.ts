import type { AgentAnnotation, Finding, Severity } from "../types";

/** What one package's review prompt is built from. Everything here is deterministic evidence; nothing is a source file. */
export interface EvidenceBundle {
  package: string;
  change: { from?: string; to?: string; bump: string; direct: boolean; dependencyType?: string };
  /** Highest deterministic severity; shown alongside any agent opinion, never replaced by it. */
  severity: Severity;
  findings: { id: string; rule: string; severity: Severity; title: string; global: boolean; routes: string[]; evidence: { type: string; ref: string; text: string }[] }[];
  /** ≤ 50 usage sites, grouped by file. */
  usages: { file: string; sites: { line: number; symbol: string; kind: string; props?: string[] }[] }[];
  routes: string[];
  api: { entry: string; symbol: string; kind: string; detail: string }[];
  manifest: { field: string; before: unknown; after: unknown }[];
  tokens: { token: string; kind: string; before?: string; after?: string }[];
  changelog?: { excerpt: string; breakingLines: string[] };
  /** Evidence refs and `file:line` the agent may cite. */
  citable: string[];
}

export interface AnnotateOptions {
  /** True for an evidence ref of the bundle, or an existing `file:line`. Claims citing nothing valid are dropped. */
  isCitable(pkg: string, citation: string): boolean;
  signal?: AbortSignal;
}

export type AnnotationOutcome = { annotation: AgentAnnotation } | { failed: string };

/** Provided by the CLI (packages/agent-acp); the core never imports an agent runtime. */
export interface Annotator {
  id: string;
  annotate(bundles: EvidenceBundle[], opts: AnnotateOptions): Promise<Map<string, AnnotationOutcome>>;
}

export type { AgentAnnotation, Finding };
