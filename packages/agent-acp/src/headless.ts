import { spawn } from "node:child_process";
import { agentEnv, shellCommand } from "./env";
import { withTimeout, type AgentRunner } from "./runner";

/** Fallback when ACP is unavailable: one-shot `claude -p` / `codex exec`, read-only, prompt on stdin. */
const HEADLESS: Record<string, { command: string; args: string[] }> = {
  claude: { command: "claude", args: ["-p", "--output-format", "json", "--permission-mode", "plan"] },
  codex: { command: "codex", args: ["exec", "--json", "--sandbox", "read-only", "-"] },
};

export const hasHeadless = (id: string) => id in HEADLESS;

/** Pull the reply text out of the CLI's JSON output; fall back to the raw stdout. */
export function headlessText(id: string, stdout: string): string {
  const trimmed = stdout.trim();
  if (id === "claude") {
    try { const j = JSON.parse(trimmed) as { result?: unknown }; if (typeof j.result === "string") return j.result; } catch { /* raw */ }
    return trimmed;
  }
  // codex --json: JSON lines; keep the last agent message.
  let last: string | undefined;
  for (const line of trimmed.split(/\r?\n/)) {
    try {
      const j = JSON.parse(line) as { item?: { type?: string; text?: string }; msg?: { type?: string; message?: string } };
      if (j.item?.type === "agent_message" && j.item.text) last = j.item.text;
      else if (j.msg?.type === "agent_message" && j.msg.message) last = j.msg.message;
    } catch { /* not a JSON line */ }
  }
  return last ?? trimmed;
}

export function createHeadlessRunner(id: string, cwd: string, timeoutMs: number, extraEnv: string[] = []): AgentRunner {
  const spec = HEADLESS[id];
  if (!spec) throw new Error(`no headless fallback for agent "${id}"`);
  return {
    id: `${id} (headless)`,
    async withSession(fn) {
      return fn((prompt) =>
        withTimeout(
          new Promise<string>((resolve, reject) => {
            const sc = shellCommand(spec.command, spec.args);
            const p = spawn(sc.command, sc.args, { cwd, env: agentEnv(extraEnv), shell: sc.shell, windowsHide: true });
            let out = "", err = "";
            p.stdout.on("data", (d: Buffer) => { out += d.toString(); });
            p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-1000); });
            p.on("error", (e) => reject(new Error(`could not start "${spec.command}": ${e.message}`)));
            p.on("close", (code) => (code === 0 ? resolve(headlessText(id, out)) : reject(new Error(`${spec.command} exited ${code}: ${err.trim().split(/\r?\n/).slice(-2).join(" | ")}`))));
            p.stdin.end(prompt);
          }),
          timeoutMs, "headless agent",
        ),
      );
    },
  };
}
