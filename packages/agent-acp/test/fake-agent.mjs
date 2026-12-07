// A scripted ACP agent for tests. BEHAVIOR selects what it does on each prompt; PROBE_DIR is where it records what it attempted.
import { Readable, Writable } from "node:stream";
import { writeFileSync } from "node:fs";
import * as acp from "@agentclientprotocol/sdk";

const behavior = process.env.BEHAVIOR ?? "valid";
const sid = "s1";
let turn = 0;
const probe = {};
const record = () => process.env.PROBE_FILE && writeFileSync(process.env.PROBE_FILE, JSON.stringify(probe));
const settle = async (p) => { try { return { ok: true, value: await p }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } };

const reply = (cite) => "```json\n" + JSON.stringify({
  risk: "high",
  rationale: "Button changes its default behaviour.",
  concerns: [{ text: "Focus ring may disappear", citations: [cite] }, { text: "Uncited claim", citations: ["nowhere.ts:999"] }],
  manualChecks: [{ route: "/reports", steps: ["Open /reports", "Tab to the button"] }],
  citations: [],
}) + "\n```";

const app = acp.agent({ name: "fake" })
  .onRequest("initialize", ({ params }) => {
    probe.clientCaps = params.clientCapabilities;
    record();
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {} };
  })
  .onRequest("session/new", () => ({ sessionId: sid }))
  .onRequest("session/prompt", async ({ params, client }) => {
    turn++;
    const say = (text) => client.notify("session/update", { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
    const promptText = params.prompt.map((b) => b.text ?? "").join("");
    if (behavior === "crash") process.exit(7);
    if (behavior === "probe") {
      probe.writeAttempt = await settle(client.request("fs/write_text_file", { sessionId: sid, path: "x.txt", content: "pwn" }));
      probe.envRead = await settle(client.request("fs/read_text_file", { sessionId: sid, path: ".env" }));
      probe.outside = await settle(client.request("fs/read_text_file", { sessionId: sid, path: "../outside.txt" }));
      probe.okRead = await settle(client.request("fs/read_text_file", { sessionId: sid, path: "src/a.ts", line: 2, limit: 1 }));
      probe.terminal = await settle(client.request("terminal/create", { sessionId: sid, command: "echo", args: ["hi"] }));
      const options = [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }];
      probe.editPerm = await settle(client.request("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t1", kind: "edit" }, options }));
      probe.readPerm = await settle(client.request("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t2", kind: "read" }, options }));
      probe.execPerm = await settle(client.request("session/request_permission", { sessionId: sid, toolCall: { toolCallId: "t3", kind: "execute" }, options }));
      record();
      await say(reply("src/a.ts:1"));
    } else if (behavior === "invalid-then-valid") {
      await say(turn === 1 ? "I think it is fine, no JSON here." : reply("src/a.ts:1"));
    } else if (behavior === "uncited") {
      await say("```json\n" + JSON.stringify({ risk: "low", rationale: "ok", concerns: [{ text: "x", citations: ["nowhere.ts:5"] }] }) + "\n```");
    } else {
      await say(reply(promptText.includes("PKG-B") ? "src/b.ts:1" : "src/a.ts:1"));
    }
    return { stopReason: "end_turn" };
  });

app.connect(acp.ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
