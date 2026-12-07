import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { decidePermission } from "./permissions";
import { agentEnv, shellCommand } from "./env";
import { safeRead } from "./safe-read";
import { withTimeout, type AgentRunner } from "./runner";

export interface AgentSpec { command: string; args: string[]; env?: string[] }

/**
 * ACP runner. The client advertises read-only file access and no terminal; permission requests
 * for anything but read/search tools are rejected; writes and terminals are refused if requested anyway.
 */
export function createAcpRunner(id: string, spec: AgentSpec, cwd: string, timeoutMs: number, onLog: (m: string) => void = () => undefined): AgentRunner {
  return {
    id,
    async withSession(fn) {
      const sc = shellCommand(spec.command, spec.args);
      const proc = spawn(sc.command, sc.args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: agentEnv(spec.env), windowsHide: true, shell: sc.shell });
      let stderr = "";
      proc.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
      const died = new Promise<never>((_, reject) => {
        proc.on("error", (e) => reject(new Error(`could not start "${spec.command}": ${e.message}`)));
        proc.on("close", (code) => reject(new Error(`agent exited (code ${code})${stderr ? `: ${stderr.trim().split(/\r?\n/).slice(-3).join(" | ")}` : ""}`)));
      });
      died.catch(() => undefined);

      const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(proc.stdout!) as ReadableStream<Uint8Array>);
      const refuse = (what: string) => () => { onLog(`agent attempted ${what}; refused`); throw new acp.RequestError(-32601, `${what} is not permitted`); };
      try {
        const work = acp
          .client({ name: "bumpscope" })
          .onRequest("session/request_permission", ({ params }) => {
            const d = decidePermission(params);
            if (d.outcome.outcome !== "selected") onLog(`agent permission request (${params.toolCall.kind ?? "unknown"}) refused`);
            return d;
          })
          .onRequest("fs/read_text_file", async ({ params }) => ({ content: await safeRead(cwd, params.path, params.line, params.limit) }))
          .onRequest("fs/write_text_file", refuse("file write"))
          .onRequest("terminal/create", refuse("terminal access"))
          .connectWith(stream, async (cx) => {
            await withTimeout(
              cx.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false }, clientInfo: { name: "bumpscope", version: "0" } }),
              timeoutMs, "agent initialize",
            );
            return cx.buildSession(cwd).withSession((session) =>
              fn(async (prompt) => {
                const turn = session.prompt(prompt);
                const [text] = await withTimeout(Promise.all([session.readText(), turn]), timeoutMs, "agent reply");
                return text;
              }),
            );
          });
        return await Promise.race([work, died]);
      } finally {
        proc.kill();
      }
    },
  };
}
