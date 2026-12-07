import type { RouteRef } from "@bumpscope/core";

/** `pages/users/[id].vue` → `/users/:id`; `index` is the directory itself; `[...slug]` and `[[opt]]` follow Nuxt. */
function segment(s: string): string {
  if (/^\[\.\.\.(.+)\]$/.test(s)) return `:${s.slice(4, -1)}(.*)*`;
  if (/^\[\[(.+)\]\]$/.test(s)) return `:${s.slice(2, -2)}?`;
  if (/^\[(.+)\]$/.test(s)) return `:${s.slice(1, -1)}`;
  return s;
}

export function nuxtPagesRoutes(files: Map<string, string>, dir: string): { routes: RouteRef[]; globalFiles: string[]; notes: string[] } {
  const base = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = base.includes("/") ? base.slice(0, base.lastIndexOf("/")) : "";
  const at = (p: string) => (root ? `${root}/${p}` : p);
  const routes: RouteRef[] = [];
  const pages = [...files.keys()].filter((f) => f.startsWith(`${base}/`) && f.endsWith(".vue")).sort();
  for (const file of pages) {
    const parts = file.slice(base.length + 1, -4).split("/");
    if (parts[parts.length - 1] === "index") parts.pop();
    const path = "/" + parts.map(segment).join("/");
    routes.push({ path, file, source: "filesystem" });
    // `users.vue` next to `users/` is the parent route: it renders around every child.
    for (let i = 1; i <= parts.length - 1; i++) {
      const parent = `${base}/${parts.slice(0, i).join("/")}.vue`;
      if (files.has(parent)) routes.push({ path, file: parent, source: "filesystem" });
    }
  }
  const globalFiles = [at("app.vue"), at("layouts/default.vue")].filter((f) => files.has(f));
  return { routes, globalFiles, notes: pages.length ? [] : [`nuxt-pages: no .vue files under ${base}/.`] };
}
