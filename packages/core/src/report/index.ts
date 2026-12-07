import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Config } from "../config/schema";
import type { Report } from "../types";
import { renderCodeQuality } from "./codequality";
import { renderHtml } from "./html";
import { renderJson } from "./json";
import { renderMarkdown } from "./markdown";
import { playwrightSelection } from "./playwright";
import { renderTerminal } from "./terminal";

export { renderHtml, renderJson, renderMarkdown, renderTerminal, renderCodeQuality };
export { playwrightSelection, routeTags, type PlaywrightSelection } from "./playwright";
export { MARKER, MAX_MD_CHARS } from "./markdown";
export { ReportSchema } from "./schema";

export type Format = "terminal" | "json" | "md" | "html" | "playwright" | "codequality";
export const ALL_FORMATS: Format[] = ["terminal", "json", "md", "html", "playwright", "codequality"];
export const DEFAULT_FORMATS: Format[] = ["terminal", "json", "md", "html"];

export async function writeReports(report: Report, formats: Format[], outDir: string, config: Pick<Config, "tags"> = { tags: {} }): Promise<string[]> {
  const written: string[] = [];
  const files: [Format, string, () => string][] = [
    ["json", "report.json", () => renderJson(report)],
    ["md", "report.md", () => renderMarkdown(report)],
    ["html", "report.html", () => renderHtml(report)],
    ["playwright", "affected-routes.json", () => JSON.stringify(playwrightSelection(report, config), null, 2) + "\n"],
    ["codequality", "gl-code-quality-report.json", () => renderCodeQuality(report.findings)],
  ];
  for (const [fmt, name, render] of files) {
    if (!formats.includes(fmt)) continue;
    await mkdir(outDir, { recursive: true });
    const p = path.join(outDir, name);
    await writeFile(p, render(), "utf8");
    written.push(p);
  }
  return written;
}
