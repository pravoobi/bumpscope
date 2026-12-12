import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pacote from "pacote";
import type { PackageOrigin } from "../lockfiles/types";
import { matchesAny } from "../util";
import { hostOf, isPublicRegistry, readRegistryConfig, type RegistryConfig } from "./registry";

/** Provides an extracted package directory (containing package.json) for name@version. */
export interface PackageSource {
  /** `origin` is the lockfile's tarball URL and integrity for this version, when known. */
  fetch(name: string, version: string, origin?: PackageOrigin): Promise<string | undefined>;
  /** Highest published version of `name` satisfying `range` (used to pick an `@types` version). */
  resolve?(name: string, range: string): Promise<string | undefined>;
  /** Why fetching name@version failed, without secrets (registry host and status only). */
  failure?(name: string, version: string): string | undefined;
  /** True when the package comes from a private registry, so its name must not be sent to public services (OSV, the public registry). */
  isPrivate?(name: string, origin?: PackageOrigin): boolean;
}

export const defaultCacheDir = () => path.join(os.homedir(), ".cache", "bumpscope", "pkgs");

const AUTH = new Set(["E401", "E403"]);
const NETWORK = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ERR_SOCKET_TIMEOUT", "EHOSTUNREACH"]);
const TLS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/;

/** A one-line reason for a failed fetch. Only the host is named: URLs may carry credentials. */
export function describeFetchError(e: unknown, host: string): string {
  const code = String((e as { code?: string })?.code ?? "");
  if (AUTH.has(code)) return `${code.slice(1)} from ${host}: credentials missing or rejected (set //${host}/:_authToken in .npmrc, or npmAuthToken in .yarnrc.yml)`;
  if (code === "E404") return `not found on ${host} (is the registry for this scope configured in .npmrc or .yarnrc.yml?)`;
  if (code === "EINTEGRITY") return `the tarball from ${host} does not match the lockfile's integrity (a different registry serves a package of the same name?)`;
  if (NETWORK.has(code)) return `cannot reach ${host} (${code})`;
  if (TLS.test(code)) return `the TLS certificate of ${host} is not trusted (${code}); set cafile in .npmrc`;
  return `${code || "error"} from ${host}`;
}

export interface PacoteSourceOptions {
  cwd: string;
  cacheDir?: string;
  offline?: boolean;
  /** Packages to treat as private in addition to those from a non-public registry (globs, `network.privatePackages`). */
  privatePackages?: string[];
  /** Registry settings; read from .npmrc / .yarnrc.yml / environment when omitted. */
  registry?: RegistryConfig;
  /** Injectable for tests. */
  pacote?: Pick<typeof pacote, "extract" | "manifest">;
}

/**
 * Fetches from the registry the project installs from. A non-public tarball URL recorded in the lockfile is tried first,
 * then `name@version` through the configured (scope) registry; the lockfile's integrity is checked either way, so a
 * same-named package from the wrong registry is rejected rather than analyzed. Never runs lifecycle scripts.
 */
export function createPacoteSource(opts: PacoteSourceOptions): PackageSource {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const registry = opts.registry ?? readRegistryConfig(opts.cwd);
  const lib = opts.pacote ?? pacote;
  const pacoteCache = path.join(path.dirname(cacheDir), "_pacote");
  const defaultHost = hostOf(registry.registryFor(""));
  const inflight = new Map<string, Promise<string | undefined>>();
  const failures = new Map<string, string>();

  /** Private tarballs are cached apart from public ones, per host, so a same-named public package is never reused. */
  const cacheSub = (host: string) => (isPublicRegistry(`https://${host}/`) ? "" : path.join("_r", host.replace(/[^a-z0-9.-]/gi, "_")));

  async function doFetch(name: string, version: string, origin?: PackageOrigin): Promise<string | undefined> {
    const key = `${name}@${version}`;
    const viaUrl = origin?.resolved && !isPublicRegistry(origin.resolved) ? origin.resolved : undefined;
    const host = hostOf(viaUrl ?? registry.registryFor(name));
    const dest = path.join(cacheDir, cacheSub(host), `${name.replace("/", "+")}@${version}`);
    if (existsSync(path.join(dest, "package.json"))) return dest;
    if (opts.offline) { failures.set(key, "not in the cache (--offline)"); return undefined; }
    const tmp = `${dest}.tmp-${process.pid}`;
    const reasons: string[] = [];
    for (const spec of viaUrl ? [viaUrl, key] : [key]) {
      try {
        await mkdir(path.dirname(dest), { recursive: true });
        await lib.extract(spec, tmp, { ...registry.opts, cache: pacoteCache, ...(origin?.integrity ? { integrity: origin.integrity } : {}) });
        await rm(dest, { recursive: true, force: true });
        await rename(tmp, dest);
        failures.delete(key);
        return dest;
      } catch (e) {
        await rm(tmp, { recursive: true, force: true });
        reasons.push(describeFetchError(e, hostOf(spec === key ? registry.registryFor(name) : spec)));
      }
    }
    failures.set(key, [...new Set(reasons)].join("; then "));
    return undefined;
  }

  return {
    async resolve(name, range) {
      try {
        const m = await lib.manifest(`${name}@${range}`, { ...registry.opts, cache: pacoteCache, ...(opts.offline ? { offline: true } : {}) });
        return m.version;
      } catch {
        return undefined;
      }
    },
    fetch(name, version, origin) {
      const key = `${name}@${version}`;
      return inflight.get(key) ?? inflight.set(key, doFetch(name, version, origin)).get(key)!;
    },
    failure: (name, version) => failures.get(`${name}@${version}`),
    isPrivate(name, origin) {
      if (opts.privatePackages?.length && matchesAny(name, opts.privatePackages)) return true;
      // A scope mapped to its own non-public registry, or a lockfile URL on a non-public host other than the default
      // registry. When every package goes through one private mirror, origin cannot be told apart: use privatePackages.
      const reg = registry.registryFor(name);
      if (!isPublicRegistry(reg) && hostOf(reg) !== defaultHost) return true;
      const host = origin?.resolved ? hostOf(origin.resolved) : "";
      return !!host && !isPublicRegistry(origin!.resolved!) && host !== defaultHost;
    },
  };
}

/** A source that passes each version's lockfile origin to `fetch` and `isPrivate`. */
export function withOrigins(source: PackageSource, origins: Map<string, PackageOrigin>): PackageSource {
  return {
    ...source,
    fetch: (name, version, origin) => source.fetch(name, version, origin ?? origins.get(`${name}@${version}`)),
    isPrivate: source.isPrivate && ((name, origin) => source.isPrivate!(name, origin ?? findOrigin(origins, name))),
  };
}

const findOrigin = (origins: Map<string, PackageOrigin>, name: string): PackageOrigin | undefined => {
  for (const [k, v] of origins) if (k.startsWith(`${name}@`) && !k.slice(name.length + 1).includes("@")) return v;
  return undefined;
};

/** Run `fn` over items with bounded concurrency, preserving result order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}
