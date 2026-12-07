import type ts from "typescript";
import type { Config } from "./config/schema";
import type { ApiChange, RouteRef, UsageSite } from "./types";

/** All analyzable source files at one ref (path relative to the analysis root → text). */
export interface SourceSnapshot {
  files: Map<string, string>;
  /** Raw tsconfig.json text, if present (used for `paths`/`baseUrl`/`jsx`). */
  tsconfig?: string;
  /** Non-source files the adapter asked for via `extraFiles` (e.g. Angular HTML templates). */
  assets?: Map<string, string>;
}

export interface PropInfo {
  name: string;
  optional: boolean;
  type: string;
}

/** Decides whether an exported symbol is a UI component and, if so, lists its props. */
export interface ComponentDetector {
  detectProps(args: { ts: typeof ts; checker: ts.TypeChecker; symbol: ts.Symbol; type: ts.Type; name: string }): PropInfo[] | undefined;
  /** Template selector of a component/directive/pipe (Angular), recorded on its ApiChanges so template usages can be mapped back to the symbol. */
  selector?(args: { ts: typeof ts; checker: ts.TypeChecker; symbol: ts.Symbol; name: string }): string | undefined;
}

export interface SourceAnalysis {
  usages: UsageSite[];
  routes: RouteRef[];
  /** file → internal files it imports (static and dynamic). */
  graph: Map<string, string[]>;
  /** Files that are always rendered (app shell, providers, root layout). Empty when unknown. */
  globalFiles: string[];
  unresolvedImports: number;
  notes: string[];
}

export interface FrameworkAdapter {
  id: string;
  /** Detect from the head manifest's dependency names. */
  detect(deps: Set<string>): boolean;
  components: ComponentDetector;
  analyzeSource(
    snapshot: SourceSnapshot,
    input: { packages: Set<string>; config: Config },
  ): Promise<SourceAnalysis>;
  /** Extra (non-source) files to load into `snapshot.assets`, e.g. /\.html$/ for templates. */
  extraFiles?: RegExp;
  /** Packages treated as critical in addition to `criticalPackages`. */
  criticalPackages?: string[];
  /**
   * Called once the library API diff is known. Lets an adapter whose usages are not
   * symbol-addressed (template selectors) map them to symbols; sites it does not return are dropped.
   */
  refineUsages?(usages: UsageSite[], api: ApiChange[]): UsageSite[];
}
