import { LOCKFILE_NAMES } from "@bumpscope/core";
import { githubProvider } from "./github";
import { gitlabProvider } from "./gitlab";
import { localProvider } from "./local";
import type { CiProvider } from "./types";

export * from "./types";
export { githubProvider, gitlabProvider, localProvider };
export { gitlabHost } from "./gitlab";

export type ProviderChoice = "auto" | "local" | "github" | "gitlab";

export function createProvider(choice: ProviderChoice, env: NodeJS.ProcessEnv = process.env): CiProvider {
  const gh = githubProvider(env), gl = gitlabProvider(env);
  if (choice === "github") return gh;
  if (choice === "gitlab") return gl;
  if (choice === "local") return localProvider;
  return [gh, gl].find((p) => p.detect(env)) ?? localProvider;
}

const MANIFESTS = new Set(["package.json", ...LOCKFILE_NAMES]);

/** CI fast path: true when the change touches a package manifest or lockfile. */
export function touchesManifests(changedFiles: string[]): boolean {
  return changedFiles.some((f) => MANIFESTS.has(f.split("/").pop()!));
}
