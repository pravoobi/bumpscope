import { appendFile, readFile } from "node:fs/promises";
import { Octokit } from "@octokit/rest";
import { ConfigError, MARKER, type GitService } from "@bumpscope/core";
import type { CiProvider, PublishResult } from "./types";

interface PullRequestEvent {
  pull_request?: { number: number; base: { sha: string }; head: { sha: string } };
}

async function readEvent(env: NodeJS.ProcessEnv): Promise<PullRequestEvent> {
  if (!env.GITHUB_EVENT_PATH) throw new ConfigError("GITHUB_EVENT_PATH is not set; pass --base/--head.");
  return JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8")) as PullRequestEvent;
}

export function githubProvider(env: NodeJS.ProcessEnv = process.env): CiProvider {
  return {
    id: "github",
    detect: (e) => e.GITHUB_ACTIONS === "true",

    async resolveRefs(git?: GitService) {
      const pr = (await readEvent(env)).pull_request;
      if (!pr) throw new ConfigError("Not a pull_request event; pass --base/--head explicitly.");
      // base.sha is the base branch tip, which may have moved since the PR branched: diff against the merge-base.
      const base = (await git?.mergeBase(pr.base.sha, pr.head.sha)) ?? pr.base.sha;
      return { base, head: pr.head.sha };
    },

    async publish(markdown): Promise<PublishResult> {
      // The job summary needs no token, so write it first.
      if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, markdown + "\n").catch(() => undefined);

      const token = env.GITHUB_TOKEN ?? env.GH_TOKEN;
      if (!token) return { status: "skipped", detail: "GITHUB_TOKEN not set (add `permissions: pull-requests: write` and pass the token); job summary written" };
      const pr = (await readEvent(env)).pull_request;
      const [owner, repo] = (env.GITHUB_REPOSITORY ?? "").split("/");
      if (!pr || !owner || !repo) return { status: "skipped", detail: "not a pull_request event; job summary written" };

      const octokit = new Octokit({ auth: token, baseUrl: env.GITHUB_API_URL, userAgent: "bumpscope" });
      try {
        const comments = await octokit.paginate(octokit.rest.issues.listComments, { owner, repo, issue_number: pr.number, per_page: 100 });
        const existing = comments.find((c) => c.body?.includes(MARKER));
        if (existing) {
          const r = await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body: markdown });
          return { status: "updated", detail: `updated comment ${existing.id}`, url: r.data.html_url };
        }
        const r = await octokit.rest.issues.createComment({ owner, repo, issue_number: pr.number, body: markdown });
        return { status: "created", detail: `created comment ${r.data.id}`, url: r.data.html_url };
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 403 || status === 401) {
          return { status: "skipped", detail: `cannot comment (HTTP ${status}): the token lacks pull-requests: write, which is normal for fork PRs; job summary written` };
        }
        throw e;
      }
    },
  };
}
