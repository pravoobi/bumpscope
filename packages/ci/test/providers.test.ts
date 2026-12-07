import http from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { MARKER, type GitService, type Report } from "@bumpscope/core";
import { createProvider, githubProvider, gitlabHost, gitlabProvider, touchesManifests } from "../src";

interface Req { method: string; url: string; headers: http.IncomingHttpHeaders; body: any }
let server: http.Server;
let base: string;
let requests: Req[] = [];
let handler: (req: Req) => { status?: number; json: unknown } = () => ({ json: [] });
let tmp: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "bumpscope-ci-"));
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const r: Req = { method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      requests.push(r);
      const out = handler(r);
      res.writeHead(out.status ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });
afterEach(() => { requests = []; handler = () => ({ json: [] }); });

const report = {} as Report;
const md = `${MARKER}\n## bumpscope\nhello`;

describe("github provider", () => {
  let n = 0;
  const event = (pr: object | undefined) => {
    const f = path.join(tmp, `event-${n++}.json`);
    writeFileSync(f, JSON.stringify(pr ? { pull_request: pr } : {}));
    return f;
  };
  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "o/r", GITHUB_API_URL: base, GITHUB_TOKEN: "secret-token",
    GITHUB_EVENT_PATH: event({ number: 7, base: { sha: "BASE" }, head: { sha: "HEAD" } }), ...extra,
  });

  it("creates a comment when none carries the marker", async () => {
    handler = (r) => (r.method === "POST" ? { status: 201, json: { id: 1, html_url: "http://x/1" } } : { json: [{ id: 5, body: "someone else" }] });
    const res = await githubProvider(env()).publish(md, report);
    expect(res).toMatchObject({ status: "created", url: "http://x/1" });
    const post = requests.find((r) => r.method === "POST")!;
    expect(post.url).toBe("/repos/o/r/issues/7/comments");
    expect(post.body.body).toBe(md);
    expect(JSON.stringify(post.headers)).toContain("secret-token"); // sent as auth...
    expect(res.detail).not.toContain("secret-token"); // ...but never reported back
  });

  it("updates the existing sticky comment instead of adding another", async () => {
    handler = (r) => (r.method === "GET" ? { json: [{ id: 5, body: "x" }, { id: 9, body: `${MARKER} old` }] } : { json: { id: 9, html_url: "http://x/9" } });
    const res = await githubProvider(env()).publish(md, report);
    expect(res.status).toBe("updated");
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
    expect(requests.find((r) => r.method === "PATCH")!.url).toBe("/repos/o/r/issues/comments/9");
  });

  it("degrades to skipped on 403 (fork PRs) and still writes the job summary", async () => {
    handler = () => ({ status: 403, json: { message: "Resource not accessible by integration" } });
    const summary = path.join(tmp, "summary.md");
    writeFileSync(summary, "");
    const res = await githubProvider(env({ GITHUB_STEP_SUMMARY: summary })).publish(md, report);
    expect(res.status).toBe("skipped");
    expect(res.detail).toMatch(/pull-requests: write/);
    expect(readFileSync(summary, "utf8")).toContain("hello");
  });

  it("skips without a token and makes no requests", async () => {
    const e = env(); delete e.GITHUB_TOKEN;
    expect((await githubProvider(e).publish(md, report)).status).toBe("skipped");
    expect(requests).toHaveLength(0);
  });

  it("resolves refs from the PR event, diffing against the merge-base", async () => {
    const git = { mergeBase: async (a: string, b: string) => `mb(${a},${b})` } as unknown as GitService;
    expect(await githubProvider(env()).resolveRefs(git)).toEqual({ base: "mb(BASE,HEAD)", head: "HEAD" });
    expect(await githubProvider(env()).resolveRefs()).toEqual({ base: "BASE", head: "HEAD" });
    await expect(githubProvider(env({ GITHUB_EVENT_PATH: event(undefined) })).resolveRefs()).rejects.toThrow(/pull_request/);
  });
});

describe("gitlab provider", () => {
  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    GITLAB_CI: "true", CI_SERVER_URL: base, CI_PROJECT_ID: "42", CI_MERGE_REQUEST_IID: "5", BUMPSCOPE_GITLAB_TOKEN: "glpat-secret",
    CI_MERGE_REQUEST_DIFF_BASE_SHA: "BASE", CI_COMMIT_SHA: "HEAD", ...extra,
  });

  it("creates a note, authenticating with the project token", async () => {
    handler = (r) => (r.method === "POST" ? { status: 201, json: { id: 77 } } : { json: [{ id: 1, system: true, body: `${MARKER} (system notes are ignored)` }] });
    const res = await gitlabProvider(env()).publish(md, report);
    expect(res).toMatchObject({ status: "created" });
    const post = requests.find((r) => r.method === "POST")!;
    expect(post.url).toBe("/api/v4/projects/42/merge_requests/5/notes");
    expect(post.headers["private-token"]).toBe("glpat-secret");
    expect(post.body.body).toBe(md);
  });

  it("updates the sticky note in place", async () => {
    handler = (r) => (r.method === "GET" ? { json: [{ id: 3, system: false, body: `${MARKER} old` }] } : { json: { id: 3 } });
    const res = await gitlabProvider(env()).publish(md, report);
    expect(res.status).toBe("updated");
    expect(requests.find((r) => r.method === "PUT")!.url).toBe("/api/v4/projects/42/merge_requests/5/notes/3");
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });

  it("skips (with guidance) when only CI_JOB_TOKEN exists, and on rejected tokens", async () => {
    const e = env(); delete e.BUMPSCOPE_GITLAB_TOKEN; e.CI_JOB_TOKEN = "job";
    const res = await gitlabProvider(e).publish(md, report);
    expect(res).toMatchObject({ status: "skipped" });
    expect(res.detail).toMatch(/CI_JOB_TOKEN/);
    expect(requests).toHaveLength(0);

    handler = () => ({ status: 401, json: { message: "401 Unauthorized" } });
    expect((await gitlabProvider(env()).publish(md, report)).status).toBe("skipped");
  });

  it("supports self-hosted instances via CI_API_V4_URL and resolves MR refs", async () => {
    expect(gitlabHost({ CI_API_V4_URL: "https://gl.corp.example/api/v4" })).toBe("https://gl.corp.example");
    expect(await gitlabProvider(env()).resolveRefs()).toEqual({ base: "BASE", head: "HEAD" });
    expect(await gitlabProvider(env({ CI_MERGE_REQUEST_SOURCE_BRANCH_SHA: "SRC" })).resolveRefs()).toEqual({ base: "BASE", head: "SRC" });
    const e = env(); delete e.CI_MERGE_REQUEST_DIFF_BASE_SHA;
    await expect(gitlabProvider(e).resolveRefs()).rejects.toThrow(/merge request/i);
  });
});

describe("provider selection and fast path", () => {
  it("auto-detects and falls back to local", () => {
    expect(createProvider("auto", { GITHUB_ACTIONS: "true" }).id).toBe("github");
    expect(createProvider("auto", { GITLAB_CI: "true" }).id).toBe("gitlab");
    expect(createProvider("auto", {}).id).toBe("local");
    expect(createProvider("gitlab", {}).id).toBe("gitlab");
  });
  it("touchesManifests recognises manifests and lockfiles at any depth", () => {
    expect(touchesManifests(["src/a.ts", "README.md"])).toBe(false);
    for (const f of ["package.json", "apps/web/package.json", "pnpm-lock.yaml", "yarn.lock", "package-lock.json"]) expect(touchesManifests(["x.ts", f])).toBe(true);
  });
});
