import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import semver from "semver";

const FILES = ["CHANGELOG.md", "changelog.md", "CHANGES.md", "HISTORY.md", "RELEASES.md"];
const BREAKING = /\b(BREAKING|breaking change|removed?|renamed?|no longer|deprecated?|drops?\b)/i;
const MAX_CHARS = 8000;

/** Slice the changelog between (from, to] and extract lines that look like breaking changes. */
export function extractChangelog(dir: string, from: string, to: string): { source: "tarball"; excerpt: string; breakingLines: string[] } | undefined {
  const file = FILES.map((f) => path.join(dir, f)).find((f) => existsSync(f));
  if (!file) return undefined;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);

  const keep: string[] = [];
  let include = false;
  for (const line of lines) {
    const m = /^#{1,4}\s*\[?v?(\d+\.\d+\.\d+[^\]\s)]*)/.exec(line);
    if (m) {
      const v = semver.valid(m[1]!);
      include = !!v && semver.gt(v, from) && semver.lte(v, to);
    }
    if (include) keep.push(line);
  }
  if (!keep.length) return undefined;
  const text = keep.join("\n");
  const breakingLines = keep.filter((l) => l.trim() && BREAKING.test(l)).map((l) => l.trim()).slice(0, 50);
  return { source: "tarball", excerpt: text.slice(0, MAX_CHARS), breakingLines };
}
