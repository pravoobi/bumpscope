import type { GitService, Report } from "@bumpscope/core";

export interface PublishResult {
  status: "created" | "updated" | "skipped";
  /** Human-readable explanation (never contains tokens). */
  detail: string;
  url?: string;
}

export interface CiProvider {
  id: "local" | "github" | "gitlab";
  detect(env: NodeJS.ProcessEnv): boolean;
  /** Base/head for the change under review. Empty object = let the analyzer pick its defaults. */
  resolveRefs(git?: GitService): Promise<{ base?: string; head?: string }>;
  /** Create or update the single sticky comment. Must not throw for "cannot post" conditions; return `skipped`. */
  publish(markdown: string, report: Report): Promise<PublishResult>;
}
