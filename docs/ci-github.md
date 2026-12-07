# GitHub

```yaml
name: bumpscope
on: pull_request
permissions:
  contents: read
  pull-requests: write        # required to post the comment
jobs:
  bumpscope:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }   # the merge base must be reachable
      - run: npm ci --ignore-scripts   # optional: lets bumpscope resolve React types for prop-level diffs
      - uses: OWNER/bumpscope@v0     # pin to a release or SHA
        with:
          fail-on: high
```

What happens:

1. Refs come from the `pull_request` event. The base is the **merge-base** of `base.sha` and `head.sha`, so a base branch that
   moved on does not pollute the diff.
2. If no `package.json` or lockfile changed, the job exits `0` immediately and posts nothing.
3. One comment carrying `<!-- bumpscope:report -->` is created, then **updated in place** on every push. The same Markdown is
   written to the job summary (needs no token).
4. Reports are uploaded as the `bumpscope-report` artifact: `report.json|md|html` and `affected-routes.json`.

Notes:

- **Fork PRs** get a read-only token. bumpscope then skips the comment (the job summary still works) and keeps the analysis exit code.
- A failed comment never changes the exit code. Exit codes: `0` ok, `1` findings at/above `fail-on`, `2` incomplete analysis, `3` error.
- Inputs are passed to the shell as environment variables, not interpolated.

## Narrowing the Playwright run

`.bumpscope/affected-routes.json`:

```json
{ "runAll": false, "tags": ["@route:/reports"], "grep": "@route:/reports", "reason": "1 route(s) affected" }
```

```yaml
- id: sel
  run: echo "grep=$(jq -r .grep .bumpscope/affected-routes.json)" >> "$GITHUB_OUTPUT"
- run: npx playwright test ${{ steps.sel.outputs.grep && format('--grep "{0}"', steps.sel.outputs.grep) }}
```

Tag your tests with the convention `@route:/reports` in the title, or map routes to your own tags with `tags` in the config.
When `runAll` is `true` (a global finding such as the app shell or a critical package changed) run the whole suite.
