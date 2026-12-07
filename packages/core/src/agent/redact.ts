/** Secret patterns removed from anything that may leave the machine (evidence bundles, files served to an agent). */
const PATTERNS: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}\b/g, "[REDACTED]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED]"],
  [/\bnpm_[A-Za-z0-9]{30,}\b/g, "[REDACTED]"],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g, "Bearer [REDACTED]"],
  [/(\/\/[^\s:/]+\/:_authToken=)[^\s]+/g, (_m, p: string) => `${p}[REDACTED]`],
  [/((?:api[_-]?key|secret|token|passw(?:or)?d|auth)[A-Za-z0-9_-]*["']?\s*[:=]\s*["']?)[^\s"',;]{8,}/gi, (_m, p: string) => `${p}[REDACTED]`],
];

export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep as string);
  return out;
}

/** Paths an agent must never read, relative to the repo root or absolute (forward slashes). */
const DENY = [/(^|\/)\.env(\.|$)/i, /\.pem$/i, /\.key$/i, /\.p12$/i, /\.pfx$/i, /(^|\/)\.npmrc$/i, /(^|\/)\.yarnrc(\.yml)?$/i, /(^|\/)id_(rsa|dsa|ecdsa|ed25519)/i, /(^|\/)secrets?(\/|$)/i, /(^|\/)\.git(\/|$)/, /(^|\/)\.aws(\/|$)/, /(^|\/)credentials(\.json)?$/i];
export const isSecretPath = (p: string) => DENY.some((re) => re.test(p.replace(/\\/g, "/")));
