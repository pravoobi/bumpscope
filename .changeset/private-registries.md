---
"bumpscope": minor
---

Fetch packages from private registries the way npm and Yarn do: `.npmrc` and `.yarnrc.yml` from the repository root down to the working directory, `NPM_CONFIG_USERCONFIG`, `npm_config_*` variables, proxies and `cafile`. Tarballs come from the lockfile's URL and must match its integrity. A failed fetch now says why (401, not found, unreachable, TLS, integrity). Private package names are never sent to OSV or used for `@types` lookups; `network.privatePackages` lists more.
