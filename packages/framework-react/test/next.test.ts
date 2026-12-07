import { describe, expect, it } from "vitest";
import { nextAppRoutes, nextPagesRoutes } from "../src/next";

const files = (...names: string[]) => new Map(names.map((n) => [n, ""]));
const pairs = (r: { routes: { path: string; file: string }[] }) => r.routes.map((x) => `${x.path} -> ${x.file}`).sort();

describe("nextjs-app", () => {
  it("maps pages, groups, dynamic segments and layouts above each page", () => {
    const r = nextAppRoutes(files(
      "app/layout.tsx", "app/page.tsx", "app/loading.tsx",
      "app/(shop)/layout.tsx", "app/(shop)/cart/page.tsx",
      "app/blog/[slug]/page.tsx", "app/docs/[...path]/page.tsx",
      "app/dashboard/layout.tsx", "app/dashboard/settings/page.tsx", "app/dashboard/@modal/login/page.tsx",
      "app/_components/page.tsx", "app/api/route.ts", "lib/page.tsx",
    ), "app");
    expect(pairs(r)).toEqual([
      "/ -> app/layout.tsx", "/ -> app/loading.tsx", "/ -> app/page.tsx",
      "/blog/:slug -> app/blog/[slug]/page.tsx", "/blog/:slug -> app/layout.tsx", "/blog/:slug -> app/loading.tsx",
      "/cart -> app/(shop)/cart/page.tsx", "/cart -> app/(shop)/layout.tsx", "/cart -> app/layout.tsx", "/cart -> app/loading.tsx",
      "/dashboard/login -> app/dashboard/@modal/login/page.tsx", "/dashboard/login -> app/dashboard/layout.tsx", "/dashboard/login -> app/layout.tsx", "/dashboard/login -> app/loading.tsx",
      "/dashboard/settings -> app/dashboard/layout.tsx", "/dashboard/settings -> app/dashboard/settings/page.tsx", "/dashboard/settings -> app/layout.tsx", "/dashboard/settings -> app/loading.tsx",
      "/docs/* -> app/docs/[...path]/page.tsx", "/docs/* -> app/layout.tsx", "/docs/* -> app/loading.tsx",
    ]);
    expect(r.globalFiles).toEqual(["app/layout.tsx"]);
  });

  it("supports a src/app directory and reports an empty one", () => {
    expect(pairs(nextAppRoutes(files("src/app/about/page.js"), "./src/app/"))).toEqual(["/about -> src/app/about/page.js"]);
    expect(nextAppRoutes(files("src/x.ts"), "app").notes[0]).toMatch(/No page files/);
  });
});

describe("nextjs-pages", () => {
  it("maps index, dynamic and nested pages; _app wraps all; api and tests are skipped", () => {
    const r = nextPagesRoutes(files(
      "pages/_app.tsx", "pages/_document.tsx", "pages/index.tsx", "pages/about.tsx",
      "pages/posts/[id].tsx", "pages/posts/index.tsx", "pages/shop/[[...slug]].tsx",
      "pages/api/hello.ts", "pages/about.test.tsx",
    ), "pages");
    expect(pairs(r).filter((p) => !p.includes("_"))).toEqual([
      "/ -> pages/index.tsx", "/about -> pages/about.tsx", "/posts -> pages/posts/index.tsx", "/posts/:id -> pages/posts/[id].tsx", "/shop/* -> pages/shop/[[...slug]].tsx",
    ]);
    expect(pairs(r)).toContain("/about -> pages/_app.tsx");
    expect(r.globalFiles.sort()).toEqual(["pages/_app.tsx", "pages/_document.tsx"]);
  });
});
