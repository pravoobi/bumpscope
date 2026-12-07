import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isSecretPath, redact } from "@bumpscope/core";
import { RequestError } from "@agentclientprotocol/sdk";

const MAX_BYTES = 1_000_000;

/**
 * Serve `fs/read_text_file`: only files inside the repo root, never secrets, with secret patterns redacted.
 * Symlinks are resolved first so a link inside the repo cannot point outside it.
 */
export async function safeRead(root: string, requested: string, line?: number | null, limit?: number | null): Promise<string> {
  const deny = (msg: string) => new RequestError(-32602, msg);
  const rootReal = await realpath(root);
  const abs = path.resolve(root, requested);
  if (isSecretPath(abs) || isSecretPath(path.relative(root, abs))) throw deny("access to this file is not permitted");
  let real: string;
  try { real = await realpath(abs); } catch { throw deny("file not found"); }
  const rel = path.relative(rootReal, real);
  if (rel.startsWith("..") || path.isAbsolute(rel)) throw deny("path is outside the repository");
  if (isSecretPath(rel)) throw deny("access to this file is not permitted");
  const st = await stat(real);
  if (!st.isFile()) throw deny("not a file");
  if (st.size > MAX_BYTES) throw deny("file too large");
  let text = await readFile(real, "utf8");
  if (line != null || limit != null) {
    const lines = text.split("\n");
    const from = Math.max(1, line ?? 1) - 1;
    text = lines.slice(from, limit != null ? from + Math.max(0, limit) : undefined).join("\n");
  }
  return redact(text);
}
