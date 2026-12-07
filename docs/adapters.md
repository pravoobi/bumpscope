# Framework adapters

The core is framework-agnostic. An adapter only **parses**: it turns source into usages, routes and an
import graph. The core does the API diff, reverse BFS, global blast radius and the severity rules.
Adapters are registered in `packages/cli/src/adapters.ts`; the core never imports them.

`framework: "auto"` picks the first adapter whose `detect()` matches the head manifest
(`@angular/core` → Angular, `react`/`next` → React). Set `framework` to force one.

## React (`@bumpscope/framework-react`)

Imports, JSX props, hook calls, namespace members; `react-router-object`, `react-router-jsx`,
`nextjs-app`, `nextjs-pages` and `manual` routes; Next.js root layout / `_app` are global.

## Angular (`@bumpscope/framework-angular`)

### What it reads
| Source | How |
|---|---|
| Library API | `static ɵcmp` / `ɵdir` / `ɵpipe` in the package `.d.ts`, read from the type arguments (no `@angular/core` types needed). Inputs are props (public alias, `required` → required); outputs are props named `(alias)`; a pipe is one prop, `transform`. The selector is recorded on each `ApiChange`. |
| TS usage | imports, re-exports and calls of the changed packages |
| Template usage | inline `template:` and `templateUrl` HTML, parsed with `@angular/compiler` (control-flow blocks, `*structural` directives, pipes in bindings). Element, attribute-directive and pipe usages become `template-element` sites carrying the bound inputs, `(outputs)` and attribute names |
| Scope | which packages a template can use: a standalone component's `imports`, or the `imports` of the `NgModule` that declares it. Local modules are followed through their `exports`; constant arrays and spreads are expanded |
| Local graph | component → `templateUrl` → local components found by selector; component → `styleUrl(s)`; so a change in a template or a shared child reaches the routes that render it |
| Routes | `angular-router` files: `component`, `loadComponent`, `children`, `loadChildren` (route arrays, `export default`, and `NgModule`s with `RouterModule.forChild`), spreads and imported route constants. Pure `redirectTo` routes are skipped |
| Global | the components / config passed to `bootstrapApplication()` / `bootstrapModule()`, and any component with selector `app-root` |

Template selectors are mapped to symbols **after** the API diff: a `<ui-button>` site becomes a usage of
`ButtonComponent` only when `ButtonComponent` changed. Template sites that match no changed symbol are
dropped, so they cost nothing in the report.

`@angular/core`, `common`, `router`, `platform-browser`, `forms`, `material`, `cdk`, `rxjs` and `zone.js` are
added to `criticalPackages` automatically when the Angular adapter is used.

### Config
```ts
export default defineConfig({
  framework: "angular",
  entries: ["src/main.ts"],
  routes: [{ kind: "angular-router", files: ["src/app/app.routes.ts"] }], // the root route file; lazy children are followed
});
```
Point `files` at the **root** route file only. Listing a lazy child file as well would add its routes
twice, once without the parent prefix.

### Performance
`ng build --stats-json` writes an esbuild metafile (`dist/<project>/stats.json`); it is found
automatically, with the built files in `dist/<project>/browser`. Lazy chunks come from
`loadComponent` / `loadChildren`. Set `perf.buildCommand: "ng build --stats-json"`.

### Not built
- NgModule `exports` diffs and provider-token diffs (a removed export of a library `NgModule` is not reported).
- Templates whose `template:` is computed (a template literal with `${}`) are skipped with a note.
- Styles listed only in `angular.json` are not linked to routes (component `styleUrl(s)` are).
- Selectors with only class parts (`.foo`) cannot be detected as usage.
- `@defer` trigger expressions are not searched for pipes.

## Writing an adapter
Implement `FrameworkAdapter` (`packages/core/src/adapter.ts`):

- `detect(deps)`, `components` (a `ComponentDetector`: props of an exported symbol, optionally its selector) and
  `analyzeSource(snapshot, { packages, config })` returning `usages`, `routes`, `graph`, `globalFiles`.
- Optional: `extraFiles` (a regexp for non-source files to load into `snapshot.assets`, such as templates),
  `criticalPackages`, and `refineUsages(usages, api)` for usages that are not symbol-addressed.
- Use `UsageSite.kind: "template-element"` for element-like usages with `propsUsed`; the prop rules treat it like JSX.
- Route helpers `emitRoutes`, `joinPaths`, `annotationRoutes` and `dedupeRoutes` are exported by the core.


## Vue (`@bumpscope/framework-vue`)

Vue 3, single-file components and Nuxt. Select it with `framework: "vue"` (auto-detected from `vue` or `nuxt`).

- **Library API**: a component is an uppercase export whose type constructs an instance with `$props` (`DefineComponent`, `defineComponent()`, `.vue` shims) or a functional component `(props) => VNode`. Props, events (`@x` ↔ `onX`) and v-model (`modelValue`) are diffed like React props; Vue's own props (`key`, `class`, `VNodeProps`) are dropped. Needs `vue` in the project's `node_modules` to resolve its types; otherwise no props are invented.
- **Usage**: `.vue` files are parsed with `@vue/compiler-sfc`. Script blocks become a virtual TypeScript file at the same line numbers, so usages (imports, composable calls with option keys, `new`) keep real `file:line`. Templates are walked for components: `<ui-button>`, `<UiButton>`, `<UI.Button>`, `<component :is>`, `components: { X }` aliases. Passed props come from attributes, `:x`, `v-model[:x]`, `@event` and `v-bind="obj"` (= `*`, unknown). Calls of imported functions inside template expressions count.
- **Components with no import** (global registration, auto-import by Nuxt or unplugin-vue-components): matched to *changed* library components by name after the API diff. A tag that also matches a project `.vue` file name is treated as a local component and only adds a dependency edge.
- **Routes**: `{ kind: "vue-router", files: ["src/router/index.ts"] }` reads `createRouter({ routes })`, `RouteRecordRaw[]` variables and a variable named `routes`; `component`, `components`, lazy `() => import()`, `defineAsyncComponent`, `children` and spreads of route arrays (also across files) are followed; redirect-only records are skipped. `{ kind: "nuxt-pages", dir: "pages" }` maps `pages/` (`[id]`, `[...slug]`, `[[opt]]`, parent `x.vue` beside `x/`); `app.vue` and `layouts/default.vue` are global.
- **Global**: the component passed to `createApp()`. Critical packages: `vue`, `vue-router`, `pinia`, `vuex`, `nuxt`, `@vueuse/core`.
- **Not built**: Vue 2 / Options-only component libraries without `$props` types, `<style>` token scoping, Nuxt auto-imported composables from project files, template-ref type narrowing, slots and `provide/inject` as API.
