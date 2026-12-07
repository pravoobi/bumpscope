import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export interface Detected {
  packageManager: string;
  framework: "react" | "angular" | "vue" | "auto";
  router?: "react-router" | "nextjs" | "angular-router" | "vue-router" | "nuxt";
  moduleFederation: boolean;
  entries: string[];
}

export function detectProject(cwd: string): Detected {
  const pkgPath = path.join(cwd, "package.json");
  const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>;
  const has = (n: string) => n in deps;

  const packageManager = existsSync(path.join(cwd, "pnpm-lock.yaml")) ? "pnpm"
    : existsSync(path.join(cwd, "yarn.lock")) ? "yarn"
    : existsSync(path.join(cwd, "package-lock.json")) ? "npm" : "unknown";

  const framework = has("@angular/core") ? "angular" : has("vue") || has("nuxt") ? "vue" : has("react") ? "react" : "auto";
  const router = has("next") ? "nextjs" : has("react-router") || has("react-router-dom") ? "react-router" : has("@angular/router") ? "angular-router" : has("nuxt") ? "nuxt" : has("vue-router") ? "vue-router" : undefined;

  const configs = readdirSync(cwd).filter((f) => /^(webpack|rspack|rsbuild|vite|rollup).*config\.[cm]?[jt]s$/.test(f));
  const moduleFederation = configs.some((f) => /ModuleFederation|federation\(/.test(readFileSync(path.join(cwd, f), "utf8")));

  const entries = ["src/main.tsx", "src/index.tsx", "app.vue", "src/main.ts", "src/index.ts", "src/main.jsx", "src/index.jsx"].filter((e) => existsSync(path.join(cwd, e)));
  return { packageManager, framework, router, moduleFederation, entries };
}

export function renderConfig(d: Detected): string {
  const routes =
    d.router === "nextjs" ? `[{ kind: "nextjs-app", dir: "app" }]`
    : d.router === "react-router" ? `[\n    // Point these at the files that declare your routes:\n    { kind: "react-router-object", files: ["src/routes/index.tsx"] },\n  ]`
    : d.router === "angular-router" ? `[
    // Point this at the file that declares your root Routes (lazy children are followed):
    { kind: "angular-router", files: ["src/app/app.routes.ts"] },
  ]`
    : d.router === "nuxt" ? `[{ kind: "nuxt-pages", dir: "pages" }]`
    : d.router === "vue-router" ? `[
    // Point this at the file that calls createRouter({ routes }) (lazy children are followed):
    { kind: "vue-router", files: ["src/router/index.ts"] },
  ]`
    : "[]";
  return `import { defineConfig } from "bumpscope";

// Detected: package manager=${d.packageManager}, framework=${d.framework}${d.router ? `, router=${d.router}` : ""}${d.moduleFederation ? ", module federation" : ""}
export default defineConfig({
  framework: "${d.framework}",
  entries: ${JSON.stringify(d.entries)},
  routes: ${routes},
  componentLibraries: [],
  ignore: ["@types/*", "eslint*", "prettier"],
${d.moduleFederation ? `  moduleFederation: { role: "host", peers: [] }, // TODO: fill in peers\n` : ""}});
`;
}
