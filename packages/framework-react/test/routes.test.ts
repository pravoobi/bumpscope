import { describe, expect, it } from "vitest";
import { parseConfig } from "@bumpscope/core";
import { reactAdapter } from "../src";
import { joinPaths } from "../src/routes";

const run = async (files: Record<string, string>, routes: object[], packages: string[] = ["lib"]) =>
  reactAdapter.analyzeSource(
    { files: new Map(Object.entries(files)), tsconfig: JSON.stringify({ compilerOptions: { jsx: "preserve", moduleResolution: "bundler" } }) },
    { packages: new Set(packages), config: parseConfig({ routes }) },
  );
const pairs = (a: { routes: { path: string; file: string }[] }) => a.routes.map((r) => `${r.path} -> ${r.file}`).sort();

describe("joinPaths", () => {
  it.each([["/", "a", "/a"], ["/a", "b", "/a/b"], ["/a", "/x", "/x"], ["/a", undefined, "/a"], ["/", "", "/"], ["/a/", "b/", "/a/b"]] as const)("%s + %s", (p, c, e) => expect(joinPaths(p, c)).toBe(e));
});

describe("route extraction", () => {
  it("JSX <Route> trees with nesting, index, Component and React.lazy", async () => {
    const a = await run({
      "src/App.tsx": `import { Routes, Route } from "react-router-dom";
import React, { Suspense } from "react";
import { Shell } from "./Shell";
import { Users } from "./Users";
const Lazy = React.lazy(() => import("./Lazy"));
export const App = () => (
  <Routes>
    <Route path="/" element={<Shell />}>
      <Route index element={<Users />} />
      <Route path="lazy" element={<Suspense fallback={null}><Lazy /></Suspense>} />
      <Route path="users/:id" Component={Users} />
    </Route>
  </Routes>
);`,
      "src/Shell.tsx": `export const Shell = () => null;`,
      "src/Users.tsx": `export const Users = () => null;`,
      "src/Lazy.tsx": `export default () => null;`,
    }, [{ kind: "react-router-jsx", files: ["src/App.tsx"] }]);
    expect(pairs(a)).toEqual([
      "/ -> src/Shell.tsx", "/ -> src/Users.tsx", "/lazy -> src/Lazy.tsx", "/lazy -> src/Shell.tsx",
      "/users/:id -> src/Shell.tsx", "/users/:id -> src/Users.tsx",
    ]);
    expect(a.notes).toEqual([]);
  });

  it("object routes referenced by variable, with RouteObject typing, aliased imports and pathless layouts", async () => {
    const a = await run({
      "src/routes.tsx": `import type { RouteObject } from "react-router-dom";
import { A } from "./A"; import B from "./B"; import { Auth as Guard } from "./Auth";
export const routes: RouteObject[] = [
  { element: <Guard />, children: [ { path: "a", element: <A /> }, { path: "b", Component: B } ] },
  { path: "/c", lazy: async () => { const m = await import("./C"); return { Component: m.default }; } },
];`,
      "src/A.tsx": "export const A = () => null;", "src/B.tsx": "export default () => null;",
      "src/Auth.tsx": "export const Auth = () => null;", "src/C.tsx": "export default () => null;",
    }, [{ kind: "react-router-object", files: ["src/routes.tsx"] }]);
    expect(pairs(a)).toEqual(["/a -> src/A.tsx", "/a -> src/Auth.tsx", "/b -> src/Auth.tsx", "/b -> src/B.tsx", "/c -> src/C.tsx"]);
  });

  it("manual map and @bumpscope-route annotations, and reports missing files", async () => {
    const a = await run({
      "src/Billing.tsx": `// @bumpscope-route /settings/billing\nexport const Billing = () => null;`,
      "src/Reports.tsx": "export {}",
    }, [{ kind: "manual", map: { "/reports": "src/Reports.tsx", "/ghost": "src/Nope.tsx" } }]);
    expect(pairs(a)).toEqual(["/reports -> src/Reports.tsx", "/settings/billing -> src/Billing.tsx"]);
    expect(a.notes.join()).toMatch(/Nope/);
  });

  it("module graph resolves tsconfig-relative imports, dynamic imports and counts unresolved ones", async () => {
    const a = await run({
      "src/a.ts": `import "./b"; export const x = () => import("./c"); import "./missing"; import "./style.css";`,
      "src/b.ts": "export {}", "src/c.ts": "export {}",
    }, []);
    expect(a.graph.get("src/a.ts")).toEqual(["src/b.ts", "src/c.ts"]);
    expect(a.unresolvedImports).toBe(1);
  });
});

describe("usage extraction", () => {
  it("records symbols, jsx props, spread, namespace members, hooks and css imports", async () => {
    const a = await run({
      "src/x.tsx": `import { Button as B, useThing, Form } from "lib/forms";
import * as UI from "lib";
import "lib/styles.css";
export const X = (p: any) => { useThing(1); UI.fmt(2); return <><B size="sm" {...p}>hi</B><UI.Card title="t" /><Form.Item /></>; };`,
    }, [], ["lib"]);
    const by = (kind: string, symbol: string) => a.usages.filter((u) => u.kind === kind && u.symbol === symbol);
    expect(by("jsx", "Button")[0]).toMatchObject({ entry: "lib/forms", propsUsed: ["*", "children", "size"] });
    expect(by("jsx", "Card")[0]!.propsUsed).toEqual(["title"]);
    expect(by("jsx", "Form")).toHaveLength(1); // compound component Form.Item counts as Form
    expect(by("hook-call", "useThing")).toHaveLength(1);
    expect(by("call", "fmt")).toHaveLength(1);
    expect(a.usages.some((u) => u.kind === "css-import")).toBe(true);
    expect(by("import", "Button")).toHaveLength(1);
  });
});
