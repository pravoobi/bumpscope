# Agent annotation (`--llm`)

Off by default. With `--llm` (or `llm.enabled: true`) bumpscope asks a coding agent, over the [Agent Client Protocol](https://agentclientprotocol.com),
to review the riskiest packages for what static analysis cannot see: changed defaults, styling/layout, timing, accessibility, focus, SSR.

```bash
bumpscope analyze --base origin/main --llm --agent claude
bumpscope analyze --base origin/main --llm-dry-run      # writes .bumpscope/llm/*.bundle.json and *.prompt.md, calls nothing
```

## Guarantees

- **Deterministic findings are never removed or re-rated.** The agent's opinion is attached to the package's primary finding and rendered as
  "Agent review (advisory)" *next to* the deterministic severity. Exit codes and `--fail-on` use the deterministic severity only.
- **Uncited claims are dropped.** Each concern must cite an evidence `ref` from the bundle or an existing `file:line`. A concern without a valid
  citation is discarded; if nothing valid is cited the whole annotation is rejected and a coverage note records the failure. One retry is made with the validation error.
- **Read-only.** The client advertises `fs.readTextFile: true`, `writeTextFile: false`, `terminal: false`. Permission requests are answered by
  *rejecting* every tool except `read`/`search`/`think`; write and terminal calls are refused even if made. `fs/read_text_file` serves only files inside the
  repo (symlinks resolved first), never `.env*`, `*.pem`, `*.key`, `.npmrc`, `.git/`, `secrets/`, SSH keys, `.aws/`, and redacts secret patterns in what it returns.
- **Minimal egress.** What leaves the machine is the evidence bundle (≤ 50 usage sites, trimmed API/manifest/changelog, redacted) plus files the agent
  reads through the guarded reader. Use `--llm-dry-run` to see exactly what would be sent. Only allow-listed environment variables reach the agent process
  (`PATH`, home/temp dirs, proxy settings, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY`, … plus names in `llm.agents.<id>.env`); CI tokens such as `GITHUB_TOKEN` do not.
- **Failure is soft.** If the agent cannot start, times out or never produces valid cited output, the report still completes; the reason is a coverage note.

## Which packages

The top `llm.maxPackages` (default 15) packages by deterministic severity, plus every `unknown` finding that has usage. Dev tooling and info-only packages are skipped.
One prompt per package in one session, so context stays small. The prompt contract is versioned (`PROMPT_VERSION` in `packages/agent-acp/src/prompt.ts`).

## Agents

`llm.agents` maps an id to `{ command, args, env? }`. Defaults pin `@agentclientprotocol/claude-agent-acp@0.115.0` and `@agentclientprotocol/codex-acp@2.13.0` via `npx`.
Authentication is whatever the agent already has (subscription login or API key env var). In CI pass `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `CODEX_API_KEY`.

`llm.fallback: "headless"` (default) retries with `claude -p --output-format json --permission-mode plan` or `codex exec --json --sandbox read-only`
when the ACP agent fails to start or dies. The headless Codex output parser is best-effort (it falls back to raw stdout); an ACP run is the supported path.

`llm.timeoutSec` (default 300) bounds each agent reply.

## Not built

A cap on total prompt tokens (open question 5): only the package count is capped. Agent-suggested *new* findings are not accepted; the agent annotates only.
