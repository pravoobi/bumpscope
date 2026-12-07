import { describe, expect, it } from "vitest";
import { advisoryFindings, applyAdvisories, queryAdvisories, type FetchLike, type PackageChange } from "../src";

const change = (name: string, from?: string, to?: string): PackageChange => ({ name, from, to, bump: "minor", direct: true, introducedBy: [], advisoriesFixed: [], isComponentLibrary: false, isCritical: false });

/** Fake OSV: vulns by name@version; page tokens for `many@1`. */
const fake = (db: Record<string, string[]>, calls: unknown[] = []): FetchLike => async (_url, init) => {
  const body = JSON.parse(init!.body!) as { queries: { package: { name: string; ecosystem: string }; version: string; page_token?: string }[] };
  calls.push(body);
  return {
    ok: true, status: 200, text: async () => "",
    json: async () => ({
      results: body.queries.map((q) => {
        const ids = db[`${q.package.name}@${q.version}`] ?? [];
        if (q.package.name === "many") return q.page_token ? { vulns: [{ id: ids[1]! }] } : { vulns: [{ id: ids[0]! }], next_page_token: "p2" };
        return { vulns: ids.map((id) => ({ id })) };
      }),
    }),
  };
};

describe("OSV advisories", () => {
  it("an advisory is fixed when present at from and absent at to", async () => {
    const calls: unknown[] = [];
    const changes = [change("a", "1.0.0", "1.0.1"), change("b", "2.0.0", "3.0.0"), change("c", undefined, "1.0.0")];
    const note = await applyAdvisories(changes, fake({ "a@1.0.0": ["GHSA-2", "GHSA-1"], "b@2.0.0": ["GHSA-9"], "b@3.0.0": ["GHSA-9"] }, calls));
    expect(note).toBeUndefined();
    expect(changes.map((c) => c.advisoriesFixed)).toEqual([["GHSA-1", "GHSA-2"], [], []]);
    expect(calls).toHaveLength(1); // one batch for all versions
    expect((calls[0] as { queries: { package: { ecosystem: string } }[] }).queries[0]!.package.ecosystem).toBe("npm");
  });

  it("follows pagination", async () => {
    const r = await queryAdvisories([{ name: "many", version: "1" }], fake({ "many@1": ["X-1", "X-2"] }));
    expect([...r.get("many@1")!].sort()).toEqual(["X-1", "X-2"]);
  });

  it("a failed lookup degrades to a note and leaves advisories empty", async () => {
    const changes = [change("a", "1.0.0", "1.0.1")];
    const note = await applyAdvisories(changes, async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => "" }));
    expect(note).toMatch(/OSV.*503/);
    expect(changes[0]!.advisoriesFixed).toEqual([]);
  });

  it("emits one info finding with evidence per package", () => {
    const c = change("a", "1.0.0", "1.0.1");
    c.advisoriesFixed = ["GHSA-1"];
    const [f] = advisoryFindings([c, change("b", "1.0.0", "1.0.1")]);
    expect(advisoryFindings([c, change("b", "1.0.0", "1.0.1")])).toHaveLength(1);
    expect(f).toMatchObject({ rule: "advisory-fixed", severity: "info", package: "a" });
    expect(f!.evidence[0]).toMatchObject({ type: "advisory", ref: "osv:GHSA-1" });
  });
});
