# Contributing

```bash
pnpm i
pnpm typecheck && pnpm build && pnpm test
pnpm dev -- analyze --base HEAD~1     # run the CLI from source against the current directory
```

- `CLAUDE.md` is the architecture and decision record. If you change a decision, update it in the same PR.
- A change to CLI flags, config or rules also updates `docs/`. A change to the report shape regenerates `docs/report.schema.json` (`pnpm schema`); CI checks this.
- Add a changeset (`pnpm changeset`) for anything user-visible. Only `bumpscope` is published.
- Every finding needs evidence, and missing evidence is `unknown`, never "safe". Output must be deterministic.
- Tests: vitest, no network (use the local fixtures). A false positive or negative is easiest to fix with a fixture pair.
- Conventional commit messages.

Reporting a wrong result: open a "false positive / false negative" issue and paste the output of `npx bumpscope explain <package>`.

## Releasing

Merging the "version packages" PR (opened by the release workflow) bumps the version and changelog; publishing is manual:

```bash
git pull && pnpm i --frozen-lockfile && pnpm test
cd packages/cli && pnpm publish --access public   # prepack builds and copies the README; use pnpm, which rewrites workspace: ranges
```
