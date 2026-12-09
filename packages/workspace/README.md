# @noemata/workspace

Provides repository discovery and tooling shared by the Noemata workspace.

## Responsibilities

- Identify the monorepo and resolve its root through `monorepo_root.ts` and `constants.ts`.
- Generate TypeScript build project references from workspace manifests and the pnpm lockfile through `bootstrap/build_project_references.ts`.
- Identify and list Git worktrees, locate managed agent checkouts, and derive worktree database names through `worktree.ts`.
- Resolve worktree port offsets and service ports through `worktree.ts`.

The package also contains shared instance-ID validation in `instance_identity.ts`. That domain helper remains here pending a separate ownership decision.

## Boundaries

Keep application config discovery and loading in [app-config](../app-config/README.md), and command/server startup in [app-bootstrap](../app-bootstrap/README.md). Executable checks, generators, deployment helpers, and development service management belong in [dev-cli](../../apps/dev-cli/README.md).

Worktree helpers inspect Git metadata and derive names or ports. Callers own process termination, database deletion, and removal of checkouts. The package has no dependency on the applications that consume these helpers.

The pnpm install hook imports `bootstrap/build_project_references.ts` before dependencies are available. Keep its eager runtime imports limited to Node built-ins; load installed libraries only in paths that run after installation.

Use package imports such as `@noemata/workspace/worktree.ts`. Run workspace checks from the repository root; this package does not introduce separate check processes or caches per package.

`detectDevelopmentContext(sourceDirectory)` in `development_context.ts` reports the Noemata source checkout root, Git worktree name, and port offset. Pass the entry point's source directory, or `null` for a published entry point. Detection is independent of the current working directory and `NOEMATA_ROOT_DIR`. It honors `NOEMATA_WORKTREE_OFFSET` and ignores ambient Git routing variables. A null worktree name means the main checkout or a source archive without Git metadata. Detection does not change ports, deployment names, or files.
