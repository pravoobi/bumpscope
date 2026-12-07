import type { CiProvider } from "./types";

/** Refs come from CLI flags / merge-base defaults; publishing is files only. */
export const localProvider: CiProvider = {
  id: "local",
  detect: () => true,
  resolveRefs: async () => ({}),
  publish: async () => ({ status: "skipped", detail: "local run: reports are written to disk only" }),
};
