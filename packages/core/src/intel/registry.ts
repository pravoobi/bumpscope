import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseYaml } from "yaml";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
const PUBLIC_HOSTS = new Set(["registry.npmjs.org", "registry.npmjs.com", "registry.yarnpkg.com"]);

/**
 * Registry settings for fetching packages, read the way npm and Yarn read them, so a project that installs from a private
 * registry is analyzed from the same registry. `opts` holds secrets (auth tokens): never log it.
 */
export interface RegistryConfig {
  /** Options for pacote / npm-registry-fetch (`registry`, `@scope:registry`, `//host/:_authToken`, `ca`, `proxy`, ...). */
  opts: Record<string, unknown>;
  /** Registry URL that serves `name`: its scope's registry, else the default. */
  registryFor(name: string): string;
  /** Config files that were read, nearest last (for --verbose; paths only). */
  files: string[];
}

export const hostOf = (url: string): string => {
  try { return new URL(url).host; } catch { return ""; }
};
export const isPublicRegistry = (url: string): boolean => PUBLIC_HOSTS.has(hostOf(url));

/** `https://npm.acme.dev/repo` → `//npm.acme.dev/repo/` (the key prefix npm uses for per-registry auth). */
export const nerfDart = (url: string): string => {
  try {
    const u = new URL(url);
    return `//${u.host}${u.pathname.replace(/\/?$/, "/")}`;
  } catch {
    return "";
  }
};

const withSlash = (url: string) => url.replace(/\/?$/, "/");

/** npm config key → npm-registry-fetch option, for the keys that differ. */
const RENAME: Record<string, string> = { "strict-ssl": "strictSSL", "https-proxy": "httpsProxy", noproxy: "noProxy", "no-proxy": "noProxy" };
const PASS = new Set(["registry", "ca", "cert", "key", "proxy", "strictSSL", "httpsProxy", "noProxy"]);

/** Expand `${VAR}`, `${VAR?}` (npm) and `${VAR:-default}` (Yarn) from the environment. */
const expand = (value: string, env: NodeJS.ProcessEnv) =>
  value.replace(/\$\{([^}:?]+)(\?|:-([^}]*))?\}/g, (_, n: string, _m: string, def?: string) => env[n] ?? def ?? "");

const unquote = (v: string) => (/^(["']).*\1$/.test(v) ? v.slice(1, -1) : v);

function setKey(out: Record<string, unknown>, rawKey: string, value: unknown, baseDir: string): void {
  const isArray = rawKey.endsWith("[]");
  let key = isArray ? rawKey.slice(0, -2) : rawKey;
  if (!key.startsWith("//") && !key.startsWith("@")) key = RENAME[key] ?? key;
  if (key === "cafile") {
    // The certificates themselves are needed; a relative path is relative to the config file.
    try { out.ca = readFileSync(path.resolve(baseDir, String(value)), "utf8"); } catch { /* unreadable cafile: TLS errors will say so */ }
    return;
  }
  if (key === "strictSSL") value = value !== false && value !== "false";
  if (!(key.startsWith("//") || key.endsWith(":registry") || PASS.has(key))) return;
  if (key === "registry" || key.endsWith(":registry")) value = withSlash(String(value));
  if (isArray) out[key] = [...(Array.isArray(out[key]) ? (out[key] as unknown[]) : []), value];
  else out[key] = value;
}

export function parseNpmrc(text: string, env: NodeJS.ProcessEnv, baseDir: string, out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    setKey(out, expand(line.slice(0, eq).trim(), env), unquote(expand(line.slice(eq + 1).trim(), env)), baseDir);
  }
  return out;
}

/** Yarn Berry `.yarnrc.yml`: `npmRegistryServer`, `npmScopes`, `npmRegistries`, auth tokens/idents, `caFilePath`, proxies. */
export function parseYarnrc(text: string, env: NodeJS.ProcessEnv, baseDir: string, out: Record<string, unknown> = {}): Record<string, unknown> {
  let doc: Record<string, unknown>;
  try { doc = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch { return out; }
  const str = (v: unknown) => (typeof v === "string" ? expand(v, env) : typeof v === "boolean" ? String(v) : undefined);
  const auth = (registry: string, entry: Record<string, unknown>) => {
    const key = nerfDart(registry);
    if (!key) return;
    const token = str(entry.npmAuthToken);
    const ident = str(entry.npmAuthIdent);
    if (token) out[`${key}:_authToken`] = token;
    else if (ident) out[`${key}:_auth`] = ident.includes(":") ? Buffer.from(ident).toString("base64") : ident;
  };
  const server = str(doc.npmRegistryServer);
  if (server) out.registry = withSlash(server);
  auth(String(out.registry ?? DEFAULT_REGISTRY), doc);
  for (const [scope, entry] of Object.entries((doc.npmScopes ?? {}) as Record<string, Record<string, unknown>>)) {
    const reg = str(entry?.npmRegistryServer);
    if (reg) out[`@${scope}:registry`] = withSlash(reg);
    auth(String(out[`@${scope}:registry`] ?? out.registry ?? DEFAULT_REGISTRY), entry ?? {});
  }
  for (const [reg, entry] of Object.entries((doc.npmRegistries ?? {}) as Record<string, Record<string, unknown>>)) {
    auth(reg.startsWith("//") ? `https:${reg}` : reg, entry ?? {});
  }
  const ca = str(doc.caFilePath);
  if (ca) setKey(out, "cafile", ca, baseDir);
  const strict = str(doc.enableStrictSsl);
  if (strict) out.strictSSL = strict !== "false";
  const hp = str(doc.httpProxy), hsp = str(doc.httpsProxy);
  if (hp) out.proxy = hp;
  if (hsp) out.httpsProxy = hsp;
  return out;
}

/** `npm_config_*` / `NPM_CONFIG_*` environment variables (highest precedence, as in npm), plus the standard proxy variables. */
export function envConfig(env: NodeJS.ProcessEnv, out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || !/^npm_config_/i.test(name)) continue;
    let key = name.slice("npm_config_".length);
    // Keys such as `//host/:_authToken` and `@scope:registry` keep their case; plain keys are lower-case with dashes.
    if (!key.startsWith("//") && !key.startsWith("@")) key = key.toLowerCase().replace(/(?!^)_/g, "-");
    setKey(out, key, value, process.cwd());
  }
  if (out.httpsProxy === undefined && (env.HTTPS_PROXY ?? env.https_proxy)) out.httpsProxy = env.HTTPS_PROXY ?? env.https_proxy;
  if (out.proxy === undefined && (env.HTTP_PROXY ?? env.http_proxy)) out.proxy = env.HTTP_PROXY ?? env.http_proxy;
  if (out.noProxy === undefined && (env.NO_PROXY ?? env.no_proxy)) out.noProxy = env.NO_PROXY ?? env.no_proxy;
  return out;
}

/** Directories from the repository root (the nearest ancestor with `.git`) down to `cwd`; just `cwd` outside a repository. */
export function projectDirs(cwd: string): string[] {
  const dirs: string[] = [];
  let dir = path.resolve(cwd);
  for (;;) {
    dirs.unshift(dir);
    if (existsSync(path.join(dir, ".git"))) return dirs;
    const parent = path.dirname(dir);
    if (parent === dir) return [path.resolve(cwd)];
    dir = parent;
  }
}

/**
 * Precedence, lowest first: user `.npmrc` (`NPM_CONFIG_USERCONFIG`, as written by actions/setup-node) and `~/.yarnrc.yml`,
 * then `.npmrc` / `.yarnrc.yml` from the repository root down to `cwd`, then `npm_config_*` environment variables.
 */
export function readRegistryConfig(cwd: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): RegistryConfig {
  const opts: Record<string, unknown> = {};
  const files: string[] = [];
  const read = (file: string, parser: typeof parseNpmrc) => {
    if (!existsSync(file)) return;
    try { parser(readFileSync(file, "utf8"), env, path.dirname(file), opts); files.push(file); } catch { /* unreadable: skip */ }
  };
  const userNpmrc = env.NPM_CONFIG_USERCONFIG ?? env.npm_config_userconfig ?? path.join(home, ".npmrc");
  read(userNpmrc, parseNpmrc);
  read(path.join(home, ".yarnrc.yml"), parseYarnrc);
  for (const dir of projectDirs(cwd)) {
    if (path.resolve(dir) === path.resolve(home)) continue; // already read as the user config
    read(path.join(dir, ".npmrc"), parseNpmrc);
    read(path.join(dir, ".yarnrc.yml"), parseYarnrc);
  }
  envConfig(env, opts);
  return {
    opts,
    files,
    registryFor(name) {
      const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")) : undefined;
      return String((scope && opts[`${scope}:registry`]) || opts.registry || DEFAULT_REGISTRY);
    },
  };
}
