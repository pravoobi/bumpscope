import { describe, expect, it } from "vitest";
import { nuxtPagesRoutes, vueAdapter } from "../src";
import { loadCompiler, parseSfc } from "../src/sfc";
import { propsOf, scanTemplate } from "../src/template";

describe("nuxt pages", () => {
  const files = new Map(["pages/index.vue", "pages/about.vue", "pages/users.vue", "pages/users/index.vue", "pages/users/[id].vue", "pages/blog/[...slug].vue", "pages/shop/[[cat]].vue", "app.vue", "layouts/default.vue"].map((f) => [f, ""]));
  it("maps files to paths, parents to children and finds the app shell", () => {
    const r = nuxtPagesRoutes(files, "pages");
    const has = (path: string, file: string) => r.routes.some((x) => x.path === path && x.file === file);
    expect(has("/", "pages/index.vue")).toBe(true);
    expect(has("/users", "pages/users/index.vue")).toBe(true);
    expect(has("/users/:id", "pages/users/[id].vue")).toBe(true);
    expect(has("/users/:id", "pages/users.vue")).toBe(true); // parent renders around the child
    expect(has("/blog/:slug(.*)*", "pages/blog/[...slug].vue")).toBe(true);
    expect(has("/shop/:cat?", "pages/shop/[[cat]].vue")).toBe(true);
    expect(r.globalFiles).toEqual(["app.vue", "layouts/default.vue"]);
  });
});

describe("template scan", () => {
  const scan = async (text: string, bindings = new Map()) => {
    const sfc = parseSfc(await loadCompiler(), "A.vue", text);
    return scanTemplate(sfc, "A.vue", bindings, true);
  };
  const b = (symbol: string, ns = false) => ({ pkg: "lib", entry: "lib", symbol, ns });

  it("reads props, v-model, events and v-bind spreads", async () => {
    const sfc = parseSfc(await loadCompiler(), "A.vue", `<template><X is-open :size="s" v-model="a" v-model:title="t" @update:model-value="f" @click="g" v-bind="o" class="c" :key="k"/></template>`);
    const el = (sfc.template!.children![0] as unknown as { props: Parameters<typeof propsOf>[0] }).props;
    expect(propsOf(el)).toEqual(["*", "isOpen", "modelValue", "onClick", "onUpdate:modelValue", "size", "title"]);
  });
  it("matches kebab, Pascal and namespaced tags to imports, and reads calls in expressions", async () => {
    const r = await scan(`<template><ui-button size="x"/><UI.Panel/><p>{{ fmt(1) }}</p><div :a="other(2)"/></template>`, new Map([["UiButton", b("UiButton")], ["UI", b("*", true)], ["fmt", b("fmt")]]));
    expect(r.bound.map((s) => [s.symbol, s.propsUsed])).toEqual([["UiButton", ["size"]], ["Panel", []]]);
    expect(r.calls.map((s) => s.symbol)).toEqual(["fmt"]);
    expect(r.unbound).toEqual([]);
  });
  it("treats unbound components as unresolved, not as library usage, and skips built-ins and native tags", async () => {
    const r = await scan(`<template><div><router-view/><transition><el-input v-model="q"/></transition><component :is="Dyn"/></div></template>`);
    expect(r.unbound.map((u) => u.tag)).toEqual(["el-input"]);
  });
});

describe("refineUsages", () => {
  it("maps unbound tags to changed library components by name (and `default` by file name) and drops the rest", () => {
    const u = (symbol: string) => ({ package: "", symbol, file: "A.vue", line: 1, column: 1, kind: "template-element" as const, propsUsed: [] });
    const api = [
      { package: "lib", entry: "lib", symbol: "ElInput", kind: "removed", detail: "" },
      { package: "lib", entry: "lib/card.vue", symbol: "default", kind: "removed", detail: "" },
    ] as never;
    const out = vueAdapter.refineUsages!([u("<el-input>"), u("<card>"), u("<nope>")], api);
    expect(out.map((s) => [s.package, s.symbol, s.entry])).toEqual([["lib", "ElInput", "lib"], ["lib", "default", "lib/card.vue"]]);
  });
});
