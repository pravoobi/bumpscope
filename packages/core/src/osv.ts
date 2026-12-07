import type { FetchLike } from "./storybook";
import type { Evidence, Finding, PackageChange } from "./types";
import { stableId } from "./util";

export const OSV_URL = "https://api.osv.dev/v1/querybatch";
const BATCH = 500;
const MAX_PAGES = 5;

interface BatchResult { vulns?: { id: string }[]; next_page_token?: string }

/** Advisory ids (GHSA/CVE/…) affecting each `name@version`, from OSV. Throws on a failed request. */
export async function queryAdvisories(
  items: { name: string; version: string }[],
  fetchImpl: FetchLike,
  timeoutMs = 15_000,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const unique = [...new Map(items.map((i) => [`${i.name}@${i.version}`, i])).values()];
  for (let i = 0; i < unique.length; i += BATCH) {
    let pending = unique.slice(i, i + BATCH).map((it) => ({ it, token: undefined as string | undefined }));
    for (let page = 0; pending.length && page < MAX_PAGES; page++) {
      const body = { queries: pending.map(({ it, token }) => ({ package: { name: it.name, ecosystem: "npm" }, version: it.version, ...(token ? { page_token: token } : {}) })) };
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      let json: { results?: BatchResult[] };
      try {
        const res = await fetchImpl(OSV_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
        if (!res.ok) throw new Error(`OSV responded ${res.status}`);
        json = (await res.json()) as { results?: BatchResult[] };
      } finally {
        clearTimeout(timer);
      }
      const results = json.results ?? [];
      if (results.length !== pending.length) throw new Error("OSV returned an unexpected number of results");
      const next: typeof pending = [];
      results.forEach((r, idx) => {
        const { it } = pending[idx]!;
        const key = `${it.name}@${it.version}`;
        const set = out.get(key) ?? out.set(key, new Set()).get(key)!;
        for (const v of r.vulns ?? []) set.add(v.id);
        if (r.next_page_token) next.push({ it, token: r.next_page_token });
      });
      pending = next;
    }
    if (pending.length) throw new Error("OSV result pages exceeded the limit");
  }
  return out;
}

/** Fills `advisoriesFixed` (present at `from`, absent at `to`). Mutates the changes; returns a note when OSV could not be queried. */
export async function applyAdvisories(changes: PackageChange[], fetchImpl: FetchLike): Promise<string | undefined> {
  const targets = changes.filter((c) => c.from && c.to);
  if (!targets.length) return undefined;
  try {
    const items = targets.flatMap((c) => [{ name: c.name, version: c.from! }, { name: c.name, version: c.to! }]);
    const found = await queryAdvisories(items, fetchImpl);
    for (const c of targets) {
      const at = found.get(`${c.name}@${c.to}`) ?? new Set<string>();
      c.advisoriesFixed = [...(found.get(`${c.name}@${c.from}`) ?? [])].filter((id) => !at.has(id)).sort();
    }
    return undefined;
  } catch (e) {
    return `Advisory lookup (OSV) failed (${(e as Error).message}); advisories fixed by this upgrade are unknown.`;
  }
}

/** One informational finding per package whose upgrade fixes known advisories. */
export function advisoryFindings(changes: PackageChange[]): Finding[] {
  return changes.filter((c) => c.advisoriesFixed.length).map((c) => {
    const evidence: Evidence[] = c.advisoriesFixed.slice(0, 20).map((id) => ({ type: "advisory", ref: `osv:${id}`, text: `${id} affects ${c.name}@${c.from} and not ${c.to} (https://osv.dev/${id})` }));
    return {
      id: stableId(c.name, "", "", "advisory-fixed"), package: c.name, rule: "advisory-fixed", severity: "info", confidence: "high",
      title: `Upgrading ${c.name} (${c.from} → ${c.to}) fixes ${c.advisoriesFixed.length} known advisor${c.advisoriesFixed.length === 1 ? "y" : "ies"}`,
      affectedRoutes: [], affectedComponents: [], global: false, evidence,
    } satisfies Finding;
  });
}
