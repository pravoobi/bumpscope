# Private registries

bumpscope downloads the old and new tarball of every changed package to diff its API. When your project installs some
packages from a private registry (Artifactory, Nexus, Verdaccio, GitHub Packages, GitLab, Azure Artifacts, …),
bumpscope fetches them from that same registry, with the credentials npm or Yarn would use. You don't need any bumpscope
configuration for this.

## Where packages are fetched from

For each version, in this order:

1. **The lockfile's tarball URL**, when it points at a non-public host (`resolved` in `package-lock.json` and
   `yarn.lock`, `resolution.tarball` in `pnpm-lock.yaml`).
2. **`name@version` through the configured registry**: the scope's registry (`@acme:registry=…`), else the default one.

Either way, the tarball must match the lockfile's `integrity`. If a registry serves a different package with the same
name (for example, the public registry instead of your private one), bumpscope rejects it and reports the mismatch.
It never analyzes the wrong package.

Yarn Berry lockfiles record no tarball URL, so Yarn Berry projects always use step 2.

## Where the settings come from

The same files npm and Yarn read. Later sources override earlier ones:

1. The user config: `NPM_CONFIG_USERCONFIG` (this is what `actions/setup-node` with `registry-url` writes), else
   `~/.npmrc`, plus `~/.yarnrc.yml`.
2. `.npmrc` and `.yarnrc.yml` in every directory from the repository root down to the directory you run bumpscope in.
3. `npm_config_*` / `NPM_CONFIG_*` environment variables, such as `NPM_CONFIG_REGISTRY` or
   `npm_config_@acme:registry`, and `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`.

Supported keys:

| `.npmrc` | `.yarnrc.yml` | Meaning |
|---|---|---|
| `registry` | `npmRegistryServer` | Default registry |
| `@scope:registry` | `npmScopes.<scope>.npmRegistryServer` | Registry for one scope |
| `//host/path/:_authToken` | `npmAuthToken`, `npmScopes.<scope>.npmAuthToken`, `npmRegistries["//host"].npmAuthToken` | Bearer token |
| `//host/path/:_auth`, `:username` + `:_password` | `npmAuthIdent` | Basic auth |
| `//host/path/:certfile` + `:keyfile` | n/a | Client certificate |
| `cafile`, `ca`, `ca[]` | `caFilePath` | Extra CA certificates (corporate TLS) |
| `strict-ssl` | `enableStrictSsl` | Verify TLS certificates |
| `proxy`, `https-proxy`, `noproxy` | `httpProxy`, `httpsProxy` | Proxy |

`${VAR}` (npm) and `${VAR:-default}` (Yarn) are expanded from the environment. bumpscope never writes tokens to logs
or reports. `--verbose` lists the config files it read, not their contents.

## When a fetch fails

The report's coverage notes say why, naming only the registry host:

```
Tarballs unavailable for 1 package(s) (@acme/ui); API/manifest evidence is missing for them.
@acme/ui: 401 from npm.acme.dev: credentials missing or rejected (set //npm.acme.dev/:_authToken in .npmrc, or npmAuthToken in .yarnrc.yml).
```

Other reasons are `not found on <host>` (usually a missing `@scope:registry`), `cannot reach <host>` (network or
proxy), an untrusted TLS certificate (set `cafile`), and an integrity mismatch. The analysis is marked incomplete, and
the package's findings fall back to what the lockfile and usage show.

## Private package names stay private

Package names from a private registry are not sent to public services:

- **OSV** (`network.osv`): these packages are left out of the query, with a note.
- **`@types` fallback**: no DefinitelyTyped lookup is made for them.

A package counts as private when its scope is mapped to a registry other than the default, or when its lockfile tarball
URL is on a non-public host other than the default registry. If a single private mirror serves *every* package, origin
can't be told apart. In that case, list your internal packages:

```ts
export default defineConfig({
  network: { osv: true, privatePackages: ["@acme/*", "internal-*"] },
});
```

## CI

GitHub Actions:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 22
    registry-url: https://npm.pkg.github.com
    scope: "@acme"
- run: npx bumpscope ci
  env:
    NODE_AUTH_TOKEN: ${{ secrets.PACKAGES_TOKEN }}
```

`setup-node` writes an `.npmrc` that reads `${NODE_AUTH_TOKEN}` and points `NPM_CONFIG_USERCONFIG` at it. The
bumpscope action runs `setup-node` without a registry, so to use the action, commit a project `.npmrc` with
`@acme:registry=…` and `//host/:_authToken=${NODE_AUTH_TOKEN}`, and set `NODE_AUTH_TOKEN` on the step.

GitLab CI: the project `.npmrc` with `//gitlab.example.com/api/v4/projects/<id>/packages/npm/:_authToken=${CI_JOB_TOKEN}`
works as it does for `npm ci`.
