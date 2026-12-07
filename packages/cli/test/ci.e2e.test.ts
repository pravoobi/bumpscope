import { execFile, execFileSync } from "node:child_process";
import http from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../../..");
const tsx = path.join(root, "node_modules/tsx/dist/cli.mjs");
const cli = path.join(root, "packages/cli/src/cli.ts");

let dir: string, server: http.Server, host: string, baseSha: string, headSha: string, noopSha: string;
let reqs: { method: string; url: string; body: any }[] = [];
const git = (...a: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...a], { cwd: dir, stdio: "pipe" }).toString().trim();
const w = (f: string, c: string | object) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), typeof c === "string" ? c : JSON.stringify(c)); };
const lock = (vite: string) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/vite": { version: vite } } });

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "bumpscope-e2e-"));
  git("init", "-q", "-b", "main");
  w("package.json", { name: "a", devDependencies: { vite: "^4.0.0" } }); w("package-lock.json", lock("4.0.0")); w("src/a.ts", "export {}");
  git("add", "-A"); git("commit", "-qm", "base"); baseSha = git("rev-parse", "HEAD");
  w("package.json", { name: "a", devDependencies: { vite: "^5.0.0" } }); w("package-lock.json", lock("5.0.0"));
  git("add", "-A"); git("commit", "-qm", "bump vite"); headSha = git("rev-parse", "HEAD");
  w("src/a.ts", "export const x = 1;"); git("add", "-A"); git("commit", "-qm", "code only"); noopSha = git("rev-parse", "HEAD");

  server = http.createServer((req, res) => {
    let raw = ""; req.on("data", (c) => (raw += c));
    req.on("end", () => {
      reqs.push({ method: req.method!, url: req.url!, body: raw ? JSON.parse(raw) : undefined });
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.method === "GET" ? [] : { id: 99 }));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  host = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const ci = async (args: string[], env: Record<string, string>) => {
  reqs = [];
  const clean = { ...process.env } as Record<string, string>;
  for (const k of Object.keys(clean)) if (/^(GITHUB|GITLAB|CI_)/.test(k)) delete clean[k];
  try {
    const r = await run("node", [tsx, cli, "ci", "--offline", ...args], { cwd: dir, env: { ...clean, ...env }, windowsHide: true });
    return { code: 0, out: r.stdout + r.stderr };
  } catch (e) {
    const x = e as { code: number; stdout: string; stderr: string };
    return { code: x.code, out: x.stdout + x.stderr };
  }
};
const gitlabEnv = (head: string) => ({ GITLAB_CI: "true", CI_SERVER_URL: host, CI_PROJECT_ID: "1", CI_MERGE_REQUEST_IID: "2", BUMPSCOPE_GITLAB_TOKEN: "t", CI_MERGE_REQUEST_DIFF_BASE_SHA: baseSha, CI_COMMIT_SHA: head });

describe("bumpscope ci (GitLab MR pipeline)", { timeout: 120_000 }, () => {
  it("analyzes the MR, posts one sticky note and writes gitlab/playwright artifacts", async () => {
    const r = await ci(["--fail-on", "medium"], gitlabEnv(headSha));
    expect(r.out).toContain("Build pipeline major upgrade: vite");
    expect(r.code).toBe(1); // medium finding at --fail-on medium
    const post = reqs.find((q) => q.method === "POST")!;
    expect(post.url).toBe("/api/v4/projects/1/merge_requests/2/notes");
    expect(post.body.body).toContain("<!-- bumpscope:report -->");
    for (const f of ["report.json", "report.md", "report.html", "affected-routes.json", "gl-code-quality-report.json"]) expect(existsSync(path.join(dir, ".bumpscope", f)), f).toBe(true);
    const cq = JSON.parse(readFileSync(path.join(dir, ".bumpscope/gl-code-quality-report.json"), "utf8"));
    expect(cq[0]).toMatchObject({ severity: "minor", location: { path: "package.json" } });
  });

  it("defaults to failing only on critical (exit 0 here) but still comments", async () => {
    const r = await ci([], gitlabEnv(headSha));
    expect(r.code).toBe(0);
    expect(reqs.some((q) => q.method === "POST")).toBe(true);
  });

  it("skips quickly, without any API calls, when no manifest or lockfile changed", async () => {
    const r = await ci([], { ...gitlabEnv(noopSha), CI_MERGE_REQUEST_DIFF_BASE_SHA: headSha });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to analyze");
    expect(reqs).toHaveLength(0);
  });

  it("keeps the analysis result when the comment cannot be posted", async () => {
    const r = await ci(["--fail-on", "medium"], { ...gitlabEnv(headSha), CI_SERVER_URL: "http://127.0.0.1:1" });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/could not publish comment/);
  });
});
