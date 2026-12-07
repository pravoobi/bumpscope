# Security

bumpscope is read-only: it never runs package lifecycle scripts, never executes the analysed app's code, and sends nothing
off the machine unless you opt in (`network.osv`, `network.changelogs`, `--llm`, `perf.lighthouse`'s `npx` fetch).

Report a vulnerability through the repository's private vulnerability reporting (Security tab → "Report a vulnerability").
Please do not open a public issue. Supported: the latest released minor version.
