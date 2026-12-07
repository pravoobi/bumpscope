import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pacote from "pacote";

/** Provides an extracted package directory (containing package.json) for name@version. */
export interface PackageSource {
  fetch(name: string, version: string): Promise<string | undefined>;
  /** Highest published version of `name` satisfying `range` (used to pick an `@types` version). */
  resolve?(name: string, range: string): Promise<string | undefined>;
}

/** Parse the subset of .npmrc pacote needs: registries and auth. Values are never logged. */
export function readNpmrc(cwd: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const file of [path.join(os.homedir(), ".npmrc"), path.join(cwd, ".npmrc")]) {
    if (!existsSync(file)) continue;
    for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      const eq = line.indexOf("=");
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim().replace(/\$\{([^}]+)\}/g, (_, n: string) => env[n] ?? "");
      if (key === "registry" || key.endsWith(":registry") || key.startsWith("//") || key === "strict-ssl" || key === "ca") out[key] = value;
    }
  }
  return out;
}

export const defaultCacheDir = () => path.join(os.homedir(), ".cache", "bumpscope", "pkgs");

/** Content-addressed by name@version. Never runs lifecycle scripts (pacote.extract only unpacks). */
export function createPacoteSource(opts: { cwd: string; cacheDir?: string; offline?: boolean }): PackageSource {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const npmrc = readNpmrc(opts.cwd);
  const inflight = new Map<string, Promise<string | undefined>>();

  async function doFetch(name: string, version: string): Promise<string | undefined> {
    const dest = path.join(cacheDir, `${name.replace("/", "+")}@${version}`);
    if (existsSync(path.join(dest, "package.json"))) return dest;
    if (opts.offline) return undefined;
    const tmp = `${dest}.tmp-${process.pid}`;
    try {
      await mkdir(cacheDir, { recursive: true });
      await pacote.extract(`${name}@${version}`, tmp, { ...npmrc, cache: path.join(path.dirname(cacheDir), "_pacote") });
      await rm(dest, { recursive: true, force: true });
      await rename(tmp, dest);
      return dest;
    } catch {
      await rm(tmp, { recursive: true, force: true });
      return undefined;
    }
  }

  return {
    async resolve(name, range) {
      try {
        const m = await pacote.manifest(`${name}@${range}`, { ...npmrc, cache: path.join(path.dirname(cacheDir), "_pacote"), ...(opts.offline ? { offline: true } : {}) });
        return m.version;
      } catch {
        return undefined;
      }
    },
    fetch(name, version) {
      const key = `${name}@${version}`;
      return inflight.get(key) ?? inflight.set(key, doFetch(name, version)).get(key)!;
    },
  };
}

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
