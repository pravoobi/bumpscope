import type { ManifestChange } from "../types";

const FIELDS: ManifestChange["field"][] = ["peerDependencies", "engines", "exports", "sideEffects", "type", "main", "module"];

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "undefined";
}

export function diffManifest(before: Record<string, unknown>, after: Record<string, unknown>): ManifestChange[] {
  return FIELDS.filter((f) => stable(before[f]) !== stable(after[f])).map((field) => ({ field, before: before[field], after: after[field] }));
}
