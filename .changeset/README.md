# Changesets

Run `pnpm changeset` in a PR that changes behaviour, CLI flags, config, rules or the report schema. Only `bumpscope`
(packages/cli) is published; the `@bumpscope/*` packages are private and inlined by tsup, so their version bumps are
folded into it. Choose `bumpscope` and the bump type (patch/minor/major; pre-1.0, breaking changes are a minor).
