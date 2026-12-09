# @noemata/dev-cli

Owns executable development tooling for the Noemata repository.

## Responsibilities

- Run workspace checks, the unit-test wrapper, and the pre-push pipeline from `checks/`.
- Install Git hooks, enforce PR/quality gates, and coordinate checks across worktrees.
- Validate dependency ownership and supply Nx's non-import task dependencies from `workspace_inputs.json`.
- Generate schemas and the shipped skill documentation hierarchy through `src/specs/`.
- Install integrations into the development projects, record distributable build snapshots, audit package versions, and manage snapshot releases.
- Provide development service-management helpers under `src/services/`, deployment access helpers under `src/deploy/`, and startup profiling.

## Boundaries

Reusable command/server startup belongs in [app-bootstrap](../../packages/app-bootstrap/README.md). Config loading belongs in [app-config](../../packages/app-config/README.md). Repository discovery, worktree identity, port offsets, and project-reference generation belong in [workspace](../../packages/workspace/README.md).

Application and CLI startup import those packages directly. Keep new production startup helpers out of `dev-cli`. The ClickHouse package still consumes `@noemata/dev-cli/services/*.ts` for development container commands; that dependency needs a separate migration.

## Running tooling

Run `pnpm all`, `pnpm all:check`, `pnpm test:run`, and `pnpm pre-push` from the repository root. These commands retain workspace-wide tool invocations and shared caches. Use `pnpm graph:dependencies` for the Nx graph and `pnpm audit:dependencies` for ownership checks.

Declare filesystem reads, subprocess targets, discovered content, and generated assets in `workspace_inputs.json` when static imports cannot express the dependency. Shared check-runner infrastructure stays here; package-specific runtime behavior stays with its owner.
