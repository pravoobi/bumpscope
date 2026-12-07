# GitLab

Copy the job from `templates/gitlab-ci.yml` (or `include:` it). It runs on merge request pipelines when a manifest or lockfile changed.

1. Create a **project access token** with the `api` scope (role Developer or higher) and store it as the masked CI/CD
   variable `BUMPSCOPE_GITLAB_TOKEN`. `CI_JOB_TOKEN` cannot create notes, so without the variable bumpscope still analyzes and
   uploads artifacts but does not comment.
2. Refs: `CI_MERGE_REQUEST_DIFF_BASE_SHA` (already the merge base) and `CI_MERGE_REQUEST_SOURCE_BRANCH_SHA` (falling back to `CI_COMMIT_SHA`).
   Use `GIT_DEPTH: "0"`.
3. One note carrying `<!-- bumpscope:report -->` is created and then edited on every push.
4. Findings also appear in the MR widget through `gl-code-quality-report.json` (critical→critical, high→major, medium→minor, low/info→info).
   Each finding points at its first usage site, or `package.json` when it has none.
5. Self-hosted GitLab works: the API host comes from `CI_SERVER_URL` (or `CI_API_V4_URL`).

Pipelines that are not merge request pipelines have no base SHA: pass `--base`/`--head` explicitly.
