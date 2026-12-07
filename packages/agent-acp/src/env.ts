/** Only these variables reach the agent process (plus names listed in `llm.agents.<id>.env`). */
const BASE = [
  "PATH", "Path", "PATHEXT", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SYSTEMROOT", "SystemRoot", "COMSPEC", "ComSpec", "TEMP", "TMP", "TMPDIR",
  "LANG", "LC_ALL", "SHELL", "USER", "USERNAME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "ProgramFiles", "ProgramFiles(x86)", "ProgramData",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS",
  "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_HOME", "GEMINI_API_KEY",
];

export function agentEnv(extra: string[] = [], source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of [...BASE, ...extra]) if (source[k] !== undefined) out[k] = source[k];
  return out;
}

/** On Windows `npx`/`claude` are .cmd shims and need a shell; quote anything with spaces so paths like "C:\Program Files\…" survive. */
export function shellCommand(command: string, args: string[]): { command: string; args: string[]; shell: boolean } {
  if (process.platform !== "win32") return { command, args, shell: false };
  const q = (s: string) => (/[\s"&|<>^()]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  return { command: [q(command), ...args.map(q)].join(" "), args: [], shell: true };
}
