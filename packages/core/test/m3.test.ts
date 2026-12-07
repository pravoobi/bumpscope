import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/loader";
import { diffTokens, parseCssTokens, parseJsonTokens, scanTokenRefs } from "../src/intel/tokens";
import { checkFederation } from "../src/mf/check";
import { readFederationConfig } from "../src/mf/config";
import { evaluatePackage } from "../src/severity/engine";
import { fetchStoryIndex, parseStoryIndex, storyLinks, type FetchLike } from "../src/storybook";
import type { PackageChange, PackageIntel } from "../src/types";

describe("design tokens", () => {
  it("parses CSS custom properties, ignoring comments", () => {
    const m = parseCssTokens(`/* --x: 1 */ :root{--a: #fff; --b:  1px  2px ;}\n.d{--c:red}`);
    expect([...m]).toEqual([["--a", "#fff"], ["--b", "1px 2px"], ["--c", "red"]]);
  });
  it("flattens token JSON (plain, style-dictionary and DTCG leaves)", () => {
    const m = parseJsonTokens(JSON.stringify({ color: { primary: { value: "#00f" }, bg: { $value: "#fff", $type: "color" } }, gap: 4 }));
    expect([...m]).toEqual([["--color-primary", "#00f"], ["--color-bg", "#fff"], ["--gap", "4"]]);
    expect(parseJsonTokens("not json").size).toBe(0);
  });
  it("diffs removed / changed / added", () => {
    const d = diffTokens(new Map([["--a", "1"], ["--b", "2"], ["--c", "3"]]), new Map([["--a", "1"], ["--b", "9"], ["--d", "4"]]));
    expect(d.map((t) => `${t.kind}:${t.token}`)).toEqual(["value-changed:--b", "removed:--c", "added:--d"]);
  });
  it("finds var() references with positions", () => {
    const refs = scanTokenRefs(new Map([["a.css", ".x{\n  color: var(--a);\n  gap: var( --b , 1px);}"], ["b.tsx", "const s = `var(--a)`;"]]), new Set(["--a"]));
    expect(refs).toEqual([{ token: "--a", file: "a.css", line: 2, column: 10 }, { token: "--a", file: "b.tsx", line: 1, column: 12 }]);
  });
  it("token rule: removed → high, changed → medium, unreferenced → nothing", () => {
    const change: PackageChange = { name: "@ui/kit", from: "1.0.0", to: "2.0.0", bump: "major", direct: true, dependencyType: "prod", introducedBy: [], advisoriesFixed: [], isComponentLibrary: true, isCritical: false };
    const intel: PackageIntel = { change, api: [], manifest: [], typesAvailable: true, tokens: [{ token: "--a", kind: "removed", before: "1" }, { token: "--b", kind: "value-changed", before: "1", after: "2" }, { token: "--c", kind: "removed", before: "1" }] };
    const site = (symbol: string) => ({ package: "@ui/kit", symbol, file: "s.css", line: 1, column: 1, kind: "token-ref" as const });
    const f = evaluatePackage(change, [site("--a"), site("--b")], { config: parseConfig({}), intel });
    expect(f.filter((x) => x.rule === "token-changed-used").map((x) => [x.title.split(" ")[2], x.severity]).sort()).toEqual([["--a", "high"], ["--b", "medium"]].sort());
    expect(f.some((x) => x.rule === "minor-patch-used" || x.rule === "major-used-no-api-diff")).toBe(false);
  });
});

describe("storybook", () => {
  const index = parseStoryIndex({
    v: 5,
    entries: {
      "forms-button--docs": { id: "forms-button--docs", title: "Forms/Button", name: "Docs", type: "docs", importPath: "./Button.mdx" },
      "forms-button--primary": { id: "forms-button--primary", title: "Forms/Button", name: "Primary", type: "story", importPath: "./Button.stories.tsx" },
      "card--basic": { id: "card--basic", title: "Surfaces/Card", name: "Basic", type: "story", importPath: "./x/Card.stories.tsx" },
      "misc--a": { id: "misc--a", title: "Misc", name: "A", type: "story", importPath: "./Tooltip.stories.tsx" },
    },
  });
  it("matches by title, then by story file stem; prefers docs", () => {
    expect(storyLinks(index, "https://sb.dev/", "Button")).toEqual(["https://sb.dev/?path=/docs/forms-button--docs", "https://sb.dev/?path=/story/forms-button--primary"]);
    expect(storyLinks(index, "https://sb.dev", "Card")).toEqual(["https://sb.dev/?path=/story/card--basic"]);
    expect(storyLinks(index, "https://sb.dev", "Tooltip")).toEqual(["https://sb.dev/?path=/story/misc--a"]);
    expect(storyLinks(index, "https://sb.dev", "Nope")).toEqual([]);
    expect(storyLinks(undefined, "https://sb.dev", "Button")).toEqual([]);
  });
  it("reads Storybook 6.4 stories.json and tolerates bad responses", async () => {
    expect(parseStoryIndex({ stories: { a: { id: "a", title: "A/B" } } })?.entries).toHaveLength(1);
    expect(parseStoryIndex({})).toBeUndefined();
    const bad: FetchLike = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => "" });
    const boom: FetchLike = async () => { throw new Error("offline"); };
    expect(await fetchStoryIndex("https://x", bad)).toBeUndefined();
    expect(await fetchStoryIndex("https://x", boom)).toBeUndefined();
  });
});

describe("module federation config reader", () => {
  it("reads name, exposes and shared (array, object, nested options, package.json-derived ranges)", () => {
    const { configs, notes } = readFederationConfig("webpack.config.js", `
const deps = require("./package.json").dependencies;
const sharedLibs = { lodash: "^4.17.0" };
module.exports = {
  plugins: [
    new ModuleFederationPlugin({
      name: "host",
      exposes: { "./Widget": "./src/Widget", "./Page": { import: "./src/Page" } },
      shared: {
        react: { singleton: true, requiredVersion: deps.react },
        "react-dom": { singleton: true, strictVersion: true, requiredVersion: "^18.2.0" },
        ...sharedLibs,
        dayjs: "^1.11.0",
      },
    }),
  ],
};`);
    expect(configs).toHaveLength(1);
    const c = configs[0]!;
    expect(c.name).toBe("host");
    expect(c.exposes).toEqual({ "./Widget": "./src/Widget", "./Page": "./src/Page" });
    expect(c.shared).toEqual([
      { name: "react", singleton: true, requiredVersionAuto: true },
      { name: "react-dom", singleton: true, strictVersion: true, requiredVersion: "^18.2.0" },
      { name: "dayjs", requiredVersion: "^1.11.0" },
    ]);
    expect(notes.some((n) => n.includes("spread"))).toBe(true);
  });
  it("reads array shared, vite federation() and rsbuild-style configs; never executes code", () => {
    expect(readFederationConfig("a.js", `new ModuleFederationPlugin({ shared: ["react", { "react-dom": { singleton: true } }] })`).configs[0]!.shared).toEqual([{ name: "react" }, { name: "react-dom", singleton: true }]);
    expect(readFederationConfig("vite.config.ts", `export default { plugins: [federation({ name: "r", shared: { react: { singleton: true } } })] }`).configs[0]).toMatchObject({ name: "r" });
    const bad = readFederationConfig("a.js", `process.exit(1); new ModuleFederationPlugin(buildOptions())`);
    expect(bad.configs).toEqual([]);
    expect(bad.notes[0]).toMatch(/not an object literal/);
  });
});

describe("module federation compatibility matrix", () => {
  const run = (shared: object, mine: string, theirs: string, extra: object = {}) =>
    checkFederation({ shared: [{ name: "react", ...shared }], installed: new Map([["react", mine]]), changed: new Set(["react"]), peers: [{ name: "reports", versions: new Map([["react", theirs]]), ...extra }] }).problems[0];
  it.each([
    ["singleton major mismatch", { singleton: true }, "19.0.0", "18.3.1", "critical"],
    ["strictVersion violated", { strictVersion: true, requiredVersion: "^18.0.0" }, "18.3.0", "19.0.0", "critical"],
    ["requiredVersion unsatisfied by peer", { requiredVersion: "^18.0.0" }, "18.3.0", "17.0.2", "high"],
    ["singleton minor drift", { singleton: true }, "18.3.1", "18.2.0", "medium"],
  ] as const)("%s → %s", (_n, shared, mine, theirs, sev) => expect(run(shared, mine, theirs)?.severity).toBe(sev));

  it("no problem when versions agree, or only the patch differs", () => {
    expect(run({ singleton: true }, "18.3.1", "18.3.1")).toBeUndefined();
    expect(run({ singleton: true }, "18.3.1", "18.3.7")).toBeUndefined();
  });
  it("peer-declared singleton and requiredVersion (from mf-manifest) are honoured", () => {
    expect(run({}, "19.0.0", "18.3.1", { singleton: new Map([["react", true]]) })?.severity).toBe("critical");
    expect(run({}, "19.0.0", "19.0.0", { required: new Map([["react", "^18.0.0"]]) })?.severity).toBe("high");
  });
  it("only changed packages are checked, and missing peer data is a note, not a pass", () => {
    const r = checkFederation({ shared: [{ name: "react", singleton: true }, { name: "lodash", singleton: true }], installed: new Map([["react", "19.0.0"], ["lodash", "4.0.0"]]), changed: new Set(["react"]), peers: [{ name: "p", versions: new Map() }] });
    expect(r.problems).toEqual([]);
    expect(r.notes[0]).toMatch(/publishes no version for shared package react/);
  });
});
