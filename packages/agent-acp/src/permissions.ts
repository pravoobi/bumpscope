import type { RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";

const READ_ONLY_KINDS = new Set(["read", "search", "think"]);

/**
 * Hard rule: only read/search tools may run. Everything else (edit, delete, move, execute, fetch, …) is rejected.
 * If the agent offers no matching option the request is cancelled, which also refuses it.
 */
export function decidePermission(req: Pick<RequestPermissionRequest, "toolCall" | "options">): RequestPermissionResponse {
  const readOnly = !!req.toolCall.kind && READ_ONLY_KINDS.has(req.toolCall.kind);
  const wanted = readOnly ? ["allow_once", "allow_always"] : ["reject_once", "reject_always"];
  for (const kind of wanted) {
    const opt = req.options.find((o) => o.kind === kind);
    if (opt) return { outcome: { outcome: "selected", optionId: opt.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}
