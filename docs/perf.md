# Performance (`--perf`)

`bumpscope --perf` answers "did this upgrade make the bundle bigger, and where?". It is opt-in because it runs your build.

```bash
bumpscope analyze --base origin/main --perf
bumpscope analyze --base origin/main --perf --base-stats ci/main-stats.json   # reuse a stats file from main's CI
```

## What runs

1. **Base**: `git worktree add --detach .bumpscope/wt-base <base>`, then a frozen install **without lifecycle scripts**
   (`npm ci --ignore-scripts`, `pnpm install --frozen-lockfile --ignore-scripts`, `yarn install --frozen-lockfile --ignore-scripts`,
   berry: `--mode=skip-build`), then `perf.buildCommand`. The worktree is removed afterwards, also on failure.
   `perf.allowScripts: true` drops the script flags; `perf.installCommand` replaces the install (`""` skips it).
2. **Head**: `perf.buildCommand` in the current tree (when `--head` is a ref, a second worktree is used).
   Your build command is **your code running**; that is the one place bumpscope executes project code, which is why `--perf` is explicit.
3. The **stats file** is found after each build (`perf.statsFile`, else common names such as `stats.json`, `dist/.vite/manifest.json`, `meta.json`).
   `--base-stats` / `--head-stats` skip the corresponding build entirely (open question 2: accept a cached base artifact).

## Supported stats

| Bundler | File | Lists modules | Notes |
|---|---|---|---|
| webpack / rspack | `webpack --json > stats.json` | yes | needs chunk modules (not a trimmed preset) |
| esbuild | metafile (`meta.json`) | yes | per-package bytes, static vs dynamic imports |
| Vite / Rollup | `build.manifest: true` | no (entry sources only) | lazy route files map to chunks; no duplicate detection or package movers |

Sizes are **gzip** computed from the emitted files (searched in `perf.outDir`, next to the stats file, `dist/`, `build/`). When they cannot be
found the report says so and uses raw bytes on both sides. Brotli is not computed.

## What is reported

- **Total** before/after/delta; **per route**: the route's lazy chunk(s) plus their non-initial static dependencies. A path with several files
  (page + layouts) is costed together. Routes bundled into the entry chunk are not lazy and are only counted in the total (a note says how many).
- **Package movers**: packages whose bundled bytes changed most (webpack and esbuild).
- **Duplicates**: a package present in more than one copy/version in the head bundle; "new" when it was not duplicated at base.
- **Static hints** (`perf-static-hint`, low): `sideEffects: false` removed, `module` (ESM) entry removed, `type: module` dropped, large
  or much-grown packages that are **not tree-shakable**, new polyfill packages. No build needed; they say where to look.
  Size is measured as the JavaScript a bundler would load: one module format (ESM if the package ships it, else CommonJS, else UMD), without source maps, typings, docs or tests. A package with an ESM build and a `sideEffects` declaration is tree-shakable and never gets a size hint; the bundle diff judges it instead.

## Budgets (`perf.budgets`)

A budget is exceeded when the delta is above the absolute limit **or** above the percentage limit *and* at least 1 KB (so tiny routes cannot trip a percentage).
Each exceeded budget is a `perf-budget-exceeded` finding (high): total (global), one per route (attached to that route), one per new duplicate package.
`totalGzipDeltaKb 25`, `totalGzipDeltaPct 5`, `routeGzipDeltaKb 15`, `routeGzipDeltaPct 10`, `newDuplicatePackages 0`.
Exit code is 1 for an exceeded budget only with `perf.failOnBudget: true` (or when `--fail-on high` is set, since the findings are high).

A side that cannot be built or measured makes the run incomplete (exit 2) with the reason in the coverage notes.

## Not built

## Lighthouse (opt-in)

`perf.lighthouse.enabled: true` with `--perf` measures the top `topRoutes` affected routes (most severe findings first) on base and head. After each side is built, `startCommand` serves that tree (cwd = the worktree for base), bumpscope waits for `baseUrl` to answer, runs Lighthouse `runs` times per route (default 3, performance category only) and stops the server. The median of each of LCP, TBT and CLS is compared.

| Key | Default | Meaning |
|---|---|---|
| `startCommand` | required | serves the built app, e.g. `pnpm preview` |
| `baseUrl` | `http://localhost:4173` | where the server listens |
| `topRoutes` | 5 | routes to measure |
| `runs` | 3 | runs per route and side |
| `command` | `npx -y lighthouse@13` | Lighthouse CLI (needs Chrome; set `chromePath` if it is not found) |
| `paths` | `{}` | concrete URL for a dynamic route, e.g. `{ "/users/:id": "/users/1" }` |
| `budgets` | 500 ms LCP, 200 ms TBT, 0.05 CLS | absolute growth of the median that counts as a regression |

Routes with params or wildcards, and micro-frontend exposes, are skipped with a note unless mapped in `paths`. A route over budget gives a `perf-lighthouse-regression` finding (medium, medium confidence: lab data is noisy). A side whose server fails to start or yields no metrics makes the run incomplete. Lighthouse needs a build of each side, so it is not measured for a side given as `--base-stats`/`--head-stats`. Results are in `Report.lighthouse`.
