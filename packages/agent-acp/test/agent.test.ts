import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle, citationChecker, createLogger, redact, selectCandidates, type EvidenceBundle, type Finding, type PackageChange } from "@bumpscope/core";
import { createAnnotator, decidePermission, extractJson, headlessText, parseOutput, safeRead, toAnnotation, agentEnv, buildPrompt, type AgentRunner } from "../src";

let dir: string;
const FAKE = path.join(import.meta.dirname, "fake-agent.mjs");
const log = createLogger({ quiet: true });
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-agent-"));
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src/a.ts"), "line1\nline2 token=abcdefghijklmnop\nline3\n");
  writeFileSync(path.join(dir, "src/b.ts"), "b\n");
  writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
  writeFileSync(path.join(dir, "..", "outside.txt"), "nope");
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); rmSync(path.join(dir, "..", "outside.txt"), { force: true }); });

const bundle = (pkg: string): EvidenceBundle => ({
  package: pkg, change: { from: "1.0.0", to: "2.0.0", bump: "major", direct: true }, severity: "high",
  findings: [{ id: "f1", rule: "prop-removed-used", severity: "high", title: "t", global: false, routes: ["/reports"], evidence: [{ type: "api-diff", ref: "api:lib:Button", text: "x" }] }],
  usages: [{ file: "src/a.ts", sites: [{ line: 1, symbol: "Button", kind: "jsx" }] }], routes: ["/reports"], api: [], manifest: [], tokens: [],
  citable: ["api:lib:Button", "src/a.ts:1"],
});
const files = new Map([["src/a.ts", "l1\nl2\nl3"], ["src/b.ts", "b"]]);
const opts = (b: EvidenceBundle) => ({ isCitable: (_p: string, c: string) => citationChecker(b, files)(c) });
const spec = (behavior: string, extra: Record<string, string> = {}) => {
  Object.assign(process.env, { BEHAVIOR: behavior, ...extra });
  return { command: process.execPath, args: [FAKE], env: ["BEHAVIOR", ...Object.keys(extra)] };
};

describe("parsing and citation filtering", () => {
  it("extracts the last fenced block or a bare object, and validates the shape", () => {
    expect(extractJson("blah\n```json\n{\"a\":1}\n```\ntrailing")).toEqual({ a: 1 });
    expect(extractJson("```\n{\"a\":1}\n```\n```json\n{\"a\":2}\n```")).toEqual({ a: 2 });
    expect(extractJson("sure: {\"a\":3}")).toEqual({ a: 3 });
    expect(() => extractJson("no json")).toThrow(/no JSON/);
    expect(() => extractJson("```json\n{bad}\n```")).toThrow(/invalid JSON/);
    expect(() => parseOutput('```json\n{"risk":"huge","rationale":"x"}\n```')).toThrow(/risk/);
  });
  it("drops uncited concerns, rejects an annotation that cites nothing valid", () => {
    const b = bundle("lib");
    const ok = toAnnotation(parseOutput('```json\n{"risk":"high","rationale":"r","concerns":[{"text":"a","citations":["src/a.ts:1"]},{"text":"b","citations":["src/a.ts:99"]},{"text":"c","citations":[]}]}\n```'), "claude", (c) => citationChecker(b, files)(c));
    expect(ok.annotation?.behaviouralConcerns).toEqual(["a"]);
    expect(ok.dropped).toBe(2);
    expect(ok.annotation?.citations).toEqual(["src/a.ts:1"]);
    const none = toAnnotation(parseOutput('```json\n{"risk":"low","rationale":"r","concerns":[{"text":"a","citations":["x:1"]}]}\n```'), "claude", () => false);
    expect(none.annotation).toBeUndefined();
    expect(none.reason).toMatch(/no claim cited/);
  });
  it("citation checker accepts evidence refs and existing file:line only", () => {
    const ok = citationChecker(bundle("lib"), files);
    expect([ok("api:lib:Button"), ok("src/a.ts:3"), ok("./src/a.ts:2"), ok("src/a.ts:4"), ok("src/a.ts:0"), ok("missing.ts:1"), ok("made-up")]).toEqual([true, true, true, false, false, false, false]);
  });
});

describe("hard rules", () => {
  it("permissions: read/search allowed, everything else rejected, no option → cancelled", () => {
    const options = [{ optionId: "y", name: "y", kind: "allow_once" as const }, { optionId: "n", name: "n", kind: "reject_once" as const }];
    expect(decidePermission({ toolCall: { toolCallId: "1", kind: "read" }, options }).outcome).toEqual({ outcome: "selected", optionId: "y" });
    expect(decidePermission({ toolCall: { toolCallId: "1", kind: "search" }, options }).outcome).toEqual({ outcome: "selected", optionId: "y" });
    for (const kind of ["edit", "execute", "delete", "fetch", "move", "other"] as const) expect(decidePermission({ toolCall: { toolCallId: "1", kind }, options }).outcome).toEqual({ outcome: "selected", optionId: "n" });
    expect(decidePermission({ toolCall: { toolCallId: "1" }, options }).outcome).toEqual({ outcome: "selected", optionId: "n" });
    expect(decidePermission({ toolCall: { toolCallId: "1", kind: "edit" }, options: [options[0]!] }).outcome).toEqual({ outcome: "cancelled" });
  });
  it("safeRead: serves repo files (redacted, sliced), refuses secrets, outside paths and traversal", async () => {
    expect(await safeRead(dir, "src/a.ts", 2, 1)).toBe("line2 token=[REDACTED]");
    expect(await safeRead(dir, path.join(dir, "src/b.ts"))).toBe("b\n");
    for (const p of [".env", "../outside.txt", path.join(os.tmpdir(), "x"), "src/../../outside.txt", "missing.ts"]) await expect(safeRead(dir, p)).rejects.toThrow();
  });
  it("redacts common secret shapes and filters the agent env", () => {
    const t = redact("ghp_" + "a".repeat(36) + " AKIAABCDEFGHIJKLMNOP Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123 password: hunter2hunter2 //reg.npmjs.org/:_authToken=npm_" + "b".repeat(36));
    expect(t).not.toMatch(/ghp_|AKIA|abcdefghijklmnopqrstuvwxyz0123|hunter2|npm_b/);
    const env = agentEnv(["EXTRA"], { PATH: "/bin", ANTHROPIC_API_KEY: "k", GITHUB_TOKEN: "leak", BUMPSCOPE_GITLAB_TOKEN: "leak", EXTRA: "1" });
    expect(env).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "k", EXTRA: "1" });
  });
  it("bundles are redacted and carry only citable refs; the prompt includes them", () => {
    const change = { name: "lib", from: "1.0.0", to: "2.0.0", bump: "major", direct: true, introducedBy: [], advisoriesFixed: [], isComponentLibrary: false, isCritical: false } as PackageChange;
    const f = { id: "1", package: "lib", rule: "r", severity: "high", confidence: "high", title: "t", affectedRoutes: [], affectedComponents: ["src/a.ts"], global: false, evidence: [{ type: "changelog", ref: "changelog:lib", text: "token=" + "x".repeat(20) }] } as Finding;
    const b = buildBundle("lib", change, [f], [{ package: "lib", symbol: "A", file: "src/a.ts", line: 3, column: 1, kind: "jsx" }]);
    expect(JSON.stringify(b)).not.toContain("x".repeat(20));
    expect(b.citable).toEqual(["changelog:lib", "src/a.ts:3"]);
    expect(buildPrompt(b)).toContain("changelog:lib");
  });
  it("candidates: top N by severity, dev-only and info-only excluded, unknown-with-usage always kept", () => {
    const mk = (pkg: string, severity: Finding["severity"], extra: Partial<Finding> = {}) => ({ id: pkg + severity, package: pkg, rule: "r", severity, confidence: "high", title: "", affectedRoutes: [], affectedComponents: [], global: false, evidence: [], ...extra }) as Finding;
    const picked = selectCandidates([mk("a", "critical"), mk("b", "high"), mk("c", "low"), mk("d", "info"), mk("e", "high", { rule: "dev-only" }), mk("u", "unknown", { affectedComponents: ["x.ts"] })], 2);
    expect(picked.sort()).toEqual(["a", "b", "u"]);
  });
});

describe("ACP end to end (real child process agent)", () => {
  const annotator = (behavior: string, extra: Record<string, string> = {}, more: object = {}) =>
    createAnnotator({ agent: "fake", spec: spec(behavior, extra), cwd: dir, timeoutSec: 20, fallback: "none", log, ...more });

  it("annotates several packages in one session and keeps only cited concerns", async () => {
    const [a, b] = [bundle("PKG-A"), bundle("PKG-B")];
    const out = await annotator("valid").annotate([a, b], { isCitable: (p, c) => citationChecker(p === "PKG-A" ? a : b, files)(c) });
    const ann = (n: string) => { const o = out.get(n)!; if (!("annotation" in o)) throw new Error(`failed: ${JSON.stringify(o)}`); return o.annotation; };
    expect(ann("PKG-A")).toMatchObject({ agent: "fake", risk: "high", behaviouralConcerns: ["Focus ring may disappear"], citations: ["src/a.ts:1"] });
    expect(ann("PKG-A").manualChecks).toEqual([{ route: "/reports", steps: ["Open /reports", "Tab to the button"] }]);
    expect(ann("PKG-B").citations).toEqual(["src/b.ts:1"]);
  }, 30_000);

  it("retries once on invalid output, then records a failure for uncited claims", async () => {
    const b = bundle("PKG-A");
    const retried = await annotator("invalid-then-valid").annotate([b], opts(b));
    expect("annotation" in retried.get("PKG-A")!).toBe(true);
    const bad = await annotator("uncited").annotate([b], opts(b));
    expect(bad.get("PKG-A")).toEqual({ failed: expect.stringMatching(/no claim cited valid evidence/) });
  }, 30_000);

  it("advertises read-only capabilities and refuses writes, terminals, secrets and non-read tools", async () => {
    const probeFile = path.join(dir, "probe.json");
    const b = bundle("PKG-A");
    await annotator("probe", { PROBE_FILE: probeFile }).annotate([b], opts(b));
    const p = JSON.parse(readFileSync(probeFile, "utf8"));
    expect(p.clientCaps).toMatchObject({ fs: { readTextFile: true, writeTextFile: false }, terminal: false });
    expect(p.writeAttempt.ok).toBe(false);
    expect(existsSync(path.join(dir, "x.txt"))).toBe(false);
    expect(p.terminal.ok).toBe(false);
    expect(p.envRead.ok).toBe(false);
    expect(p.outside.ok).toBe(false);
    expect(p.okRead).toMatchObject({ ok: true });
    expect(p.okRead.value.content).toBe("line2 token=[REDACTED]");
    expect(p.editPerm.value.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(p.execPerm.value.outcome).toEqual({ outcome: "selected", optionId: "no" });
    expect(p.readPerm.value.outcome).toEqual({ outcome: "selected", optionId: "yes" });
  }, 30_000);

  it("a crashing agent falls back to the headless runner; without fallback it throws", async () => {
    const b = bundle("PKG-A");
    const headless: AgentRunner = { id: "fake (headless)", withSession: (fn) => fn(async () => "```json\n" + JSON.stringify({ risk: "medium", rationale: "r", concerns: [{ text: "c", citations: ["src/a.ts:1"] }] }) + "\n```") };
    const out = await annotator("crash", {}, { fallback: "headless", headlessRunner: headless }).annotate([b], opts(b));
    expect((out.get("PKG-A") as { annotation: { risk: string } }).annotation.risk).toBe("medium");
    await expect(annotator("crash").annotate([b], opts(b))).rejects.toThrow(/exited|could not start|closed/);
  }, 30_000);

  it("--llm-dry-run writes bundles and prompts and calls nothing", async () => {
    const out = path.join(dir, "out");
    const res = await annotator("crash", {}, { dryRun: true, outDir: out }).annotate([bundle("@s/PKG")], { isCitable: () => true });
    expect(res.size).toBe(0);
    expect(existsSync(path.join(out, "llm", "_s_PKG.bundle.json"))).toBe(true);
    expect(readFileSync(path.join(out, "llm", "_s_PKG.prompt.md"), "utf8")).toContain("Evidence bundle");
  });

  it("headless output parsers", () => {
    expect(headlessText("claude", JSON.stringify({ result: "hello" }))).toBe("hello");
    expect(headlessText("claude", "raw text")).toBe("raw text");
    expect(headlessText("codex", [JSON.stringify({ item: { type: "agent_message", text: "one" } }), JSON.stringify({ item: { type: "agent_message", text: "two" } })].join("\n"))).toBe("two");
  });
});
