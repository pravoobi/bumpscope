import { Gitlab } from "@gitbeaker/rest";
import { ConfigError, MARKER } from "@bumpscope/core";
import type { CiProvider, PublishResult } from "./types";

/** `CI_SERVER_URL`, or `CI_API_V4_URL` minus its `/api/v4` suffix (self-hosted instances work either way). */
export function gitlabHost(env: NodeJS.ProcessEnv): string | undefined {
  return env.CI_SERVER_URL ?? env.CI_API_V4_URL?.replace(/\/api\/v4\/?$/, "");
}

export function gitlabProvider(env: NodeJS.ProcessEnv = process.env): CiProvider {
  return {
    id: "gitlab",
    detect: (e) => e.GITLAB_CI === "true",

    async resolveRefs() {
      const base = env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
      const head = env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA || env.CI_COMMIT_SHA;
      if (!base || !head) throw new ConfigError("Not a merge request pipeline (CI_MERGE_REQUEST_DIFF_BASE_SHA is unset); pass --base/--head.");
      return { base, head };
    },

    async publish(markdown): Promise<PublishResult> {
      // CI_JOB_TOKEN cannot create notes, so a project access token with `api` scope is required.
      const token = env.BUMPSCOPE_GITLAB_TOKEN;
      if (!token) return { status: "skipped", detail: "BUMPSCOPE_GITLAB_TOKEN not set (project access token with `api` scope; CI_JOB_TOKEN cannot post notes)" };
      const host = gitlabHost(env);
      const projectId = env.CI_PROJECT_ID;
      const iid = Number(env.CI_MERGE_REQUEST_IID);
      if (!host || !projectId || !Number.isInteger(iid) || iid < 1) return { status: "skipped", detail: "not a merge request pipeline" };

      const api = new Gitlab({ host, token });
      try {
        const notes = await api.MergeRequestNotes.all(projectId, iid, { perPage: 100 });
        const existing = notes.find((n) => !n.system && typeof n.body === "string" && n.body.includes(MARKER));
        if (existing) {
          await api.MergeRequestNotes.edit(projectId, iid, existing.id, { body: markdown });
          return { status: "updated", detail: `updated note ${existing.id}` };
        }
        const n = await api.MergeRequestNotes.create(projectId, iid, markdown);
        return { status: "created", detail: `created note ${n.id}` };
      } catch (e) {
        const text = String((e as { cause?: { response?: { status?: number } }; message?: string }).message ?? e);
        if (/401|403|Unauthorized|Forbidden/i.test(text)) return { status: "skipped", detail: "cannot post note: token rejected (needs `api` scope on this project)" };
        throw e;
      }
    },
  };
}
