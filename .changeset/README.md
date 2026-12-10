# Changesets

This folder is managed by [changesets](https://github.com/changesets/changesets).
The publishable packages are versioned and released here: the `noemata` CLI,
`@noemata/integration-sdk`, `@noemata/demo`, `@noemata/integrations` (the
integrations the CLI ships, published so a project can pin them), and the
integration packages
installed from npm (`@noemata/integration-docker`). Every other workspace
package is `private` and ignored. `@noemata/integrations` publishes the `dist/`
its `prepack` build writes (`publishConfig.directory`): a generated
`package.json` whose `exports` point at the built modules, with the frame packs,
skills, schemas, and the `@noemata/docs` content copied beside them.

Add a changeset for any change that affects what a published package does for
consumers: `pnpm changeset`. (Changes confined to `private` packages with no
effect on a published one — and chores, tests, or internal docs — don't need
one.)

## Publishing

Two channels, each a single top-level command so the npm dist-tag is never set
by hand.

**`latest` — real releases.** Two steps, because the version bump is deliberate
and reviewed:

1. `pnpm version-packages` — rehearse upgrades from the last canary and every
   release (`pnpm upgrade:history`), then consume pending changesets, bump the
   version, write the changelog. Commit this (the "Version Packages" change).
2. `pnpm release` — `changeset publish` to the `latest` dist-tag and create git
   tags. Runs the package's `prepack` → `build:dist`, which bundles the CLI and
   vendors the prebuilt UI into `apps/noemata-cli/.build/dist/`.

**Canary — per-commit snapshots.** One command:

```sh
pnpm release:snapshot           # publish <version>-canary-<commit> under the `canary` tag
pnpm release:snapshot pr-123    # ...or under any other dist-tag
```

It stamps each package with a prerelease of the release its branch leads to:
the next minor on `main`, or the next patch on a `release/<major>.<minor>`
branch, with a `-<tag>-<commit>` suffix. A package at `0.2.0` on `main` is
published as `0.3.0-canary-<sha>`. Pending changesets do not affect the snapshot
version. The script then runs `pnpm --filter <name> publish --tag <tag>
--no-git-checks` for each package in dependency order (see
`apps/dev-cli/release/snapshot.mts`).
Snapshots publish under a **non-`latest` dist-tag**, so a plain `npm i noemata`
never picks them up — consumers opt in with `noemata@canary`. The wrapper
refuses to run on a dirty tree and hard-restores the tree afterward, because
stamping the version is a throwaway mutation that must never be committed.

<!-- TODO(release): `pnpm release:snapshot` is not yet automated. Wire a GitHub
     Action to run it on every push to `main` so a canary publishes per commit.
     Until then, run it manually. -->

## Local development (no publish)

`pnpm cli:dist` builds the distributable; `pnpm cli:link` builds it and symlinks
the global `noemata` to it via `npm link`.

See the [common questions](https://github.com/changesets/changesets/blob/main/docs/common-questions.md)
for more detail.
