import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AnnotateOptions, AnnotationOutcome, Annotator, EvidenceBundle, Logger } from "@bumpscope/core";
import { createAcpRunner, type AgentSpec } from "./acp";
import { createHeadlessRunner, hasHeadless } from "./headless";
import { buildPrompt, PROMPT_VERSION, retryPrompt } from "./prompt";
import type { AgentRunner } from "./runner";
import { parseOutput, toAnnotation } from "./schema";

export interface AnnotatorOptions {
  agent: string;
  spec: AgentSpec;
  cwd: string;
  timeoutSec: number;
  fallback: "headless" | "none";
  log: Logger;
  /** Write the bundles and prompts to `<outDir>/llm/` and call nothing. */
  dryRun?: boolean;
  outDir?: string;
  /** Test seam: replaces the ACP runner. */
  runner?: AgentRunner;
  headlessRunner?: AgentRunner;
}

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_");

/** Ask for one package; one retry with the validation error appended. */
async function annotateOne(ask: (p: string) => Promise<string>, bundle: EvidenceBundle, agent: string, opts: AnnotateOptions, log: Logger): Promise<AnnotationOutcome> {
  let prompt = buildPrompt(bundle);
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await ask(prompt);
    try {
      const res = toAnnotation(parseOutput(reply), agent, (c) => opts.isCitable(bundle.package, c));
      if (res.annotation) {
        if (res.dropped) log.debug(`${bundle.package}: dropped ${res.dropped} uncited concern(s)`);
        return { annotation: res.annotation };
      }
      lastError = res.reason ?? "rejected";
    } catch (e) {
      lastError = (e as Error).message;
    }
    prompt = retryPrompt(lastError);
  }
  return { failed: lastError };
}

export function createAnnotator(o: AnnotatorOptions): Annotator {
  const timeoutMs = o.timeoutSec * 1000;
  return {
    id: o.agent,
    async annotate(bundles, opts) {
      if (o.dryRun) {
        const dir = path.join(o.outDir ?? path.join(o.cwd, ".bumpscope"), "llm");
        await mkdir(dir, { recursive: true });
        for (const b of bundles) {
          await writeFile(path.join(dir, `${safeName(b.package)}.bundle.json`), JSON.stringify(b, null, 2), "utf8");
          await writeFile(path.join(dir, `${safeName(b.package)}.prompt.md`), `<!-- prompt v${PROMPT_VERSION} -->\n${buildPrompt(b)}\n`, "utf8");
        }
        o.log.info(`llm dry run: ${bundles.length} bundle(s) written to ${dir}; nothing was sent.`);
        return new Map();
      }

      const run = async (runner: AgentRunner) => {
        const out = new Map<string, AnnotationOutcome>();
        await runner.withSession(async (ask) => {
          for (const b of bundles) {
            o.log.info(`llm: reviewing ${b.package} with ${runner.id}`);
            try { out.set(b.package, await annotateOne(ask, b, o.agent, opts, o.log)); }
            catch (e) { out.set(b.package, { failed: (e as Error).message }); if (/exited|could not start|timed out/.test((e as Error).message)) throw e; }
          }
        });
        return out;
      };

      const primary = o.runner ?? createAcpRunner(o.agent, o.spec, o.cwd, timeoutMs, (m) => o.log.warn(m));
      try {
        return await run(primary);
      } catch (e) {
        const canFallback = o.fallback === "headless" && (o.headlessRunner || hasHeadless(o.agent));
        if (!canFallback) throw e;
        o.log.warn(`ACP agent failed (${(e as Error).message}); falling back to headless ${o.agent}.`);
        return run(o.headlessRunner ?? createHeadlessRunner(o.agent, o.cwd, timeoutMs, o.spec.env));
      }
    },
  };
}
