# Packages

Packages are orchestrated via `pnpm`, which is a package management tool with good support for monorepos.

Conventions:

- Workspace packages always start with `@noemata`, e.g. `@noemata/logger`.
- Each package declares its imports directly. Production source, including exported types, uses `dependencies`, `peerDependencies`, or `optionalDependencies`. Tests and build tooling may use `devDependencies`.
- Shared development tools are listed in `workspace_inputs.json` under `shared_dev_dependencies` and declared at the root. Workspace libraries always require a direct declaration, including in nested integration packages.
- Dependencies used by multiple packages belong in the catalog in `pnpm-workspace.yaml`.
- Import `lodash-es` and `date-fns` functions from their own modules (`lodash-es/isEqual.js`, `date-fns/format`). Node and Vitest load every module from each package's main entry. ESLint rejects those entries; `packages/dev-config/src/eslint/whole_library_imports.mjs` lists them.
- General TypeScript utility types and primitive guards belong in `@noemata/std-types`. This package has no runtime library dependencies.
- For shared code with separate Node and browser implementations, use a conditional `package.json` `imports` entry. In `@noemata/cwd`, `#file_hash` maps `types` to a declaration in `src/shared`, `browser` to the browser implementation, and `default` to the Node implementation. Vite selects `browser`; Node and esbuild's `node` platform select `default`. Vitest uses `default` in both `node` and `happy-dom` environments, so test the browser implementation directly.

## Application startup packages

- `@noemata/app-config` owns application config file discovery, file and environment loading, schema-aware layering, redaction, and telemetry config loading. Application schemas and defaults remain in `@noemata/specs`; load them lazily through `app-config` until they move to their domain owners.
- `@noemata/app-bootstrap` owns command arguments, help, logging flags, readiness, and configuration/telemetry startup. Use `run.ts` for commands and `run_with_app_config.ts` when the callback needs the full application config. Import option types from `types.ts` and readiness helpers from `ready_signal.ts`.
- `@noemata/telemetry` owns telemetry schemas, defaults, environment constants, resolution of supplied configuration layers, SDK initialization, and shutdown. It does not discover or read application config files.
- `@noemata/workspace` owns repository discovery, Git worktree identity and offsets, and build project references. Worktree helpers live in `worktree.ts`.
- `@noemata/dev-cli` owns development commands, generators, checks, and development service management.
- `@noemata/changed-files` lists files changed between two Git refs (`collectChangedFiles`) and selects affected files through the workspace import graph (`createAffectedFileSelector`). The graph links each `#` import to every target except `types`. The package reads no repository configuration; `dev-cli` supplies candidate files, `workspace_inputs.json` tasks, and test-runner rules.
- `@noemata/specs` owns API contracts and typed-client definitions; its remaining application schemas and Fastify adapters need separate migrations.
- `@noemata/tinyschema` provides `mergeSchemaValues` for merging object layers against schemas, including replacement of external union variants. Use `ts.generic` for lexical schema parameters; see `packages/tinyschema/README.md` for definition sharing, recursion, and draft support.

Dependency direction is `app-bootstrap → app-config → specs`, with both startup packages depending on telemetry. Telemetry depends on schema utilities and has no dependency on application configuration, bootstrap, or workspace tooling. Keep database clients, workflow execution, API routing, and deployment management out of the startup packages.

## Dependency ownership

Run `pnpm audit:dependencies` to validate non-import task metadata and check production dependency ownership with Knip strict mode. `pnpm all` includes this check and ESLint's `import/no-extraneous-dependencies` rule for direct source imports. Knip detects imports, re-exports, literal resolution calls and supported subprocess commands. Run `pnpm knip` for the complete development and unused-code analysis.

Knip excludes tests, stories, build scripts and `development_sources` from production ownership checks. ESLint permits shared root tools only in development files. ESLint checks type imports as well as runtime imports. Knip also checks dependencies referenced by published declarations when those declarations exist. The existing relative-import ESLint rule requires package imports and preserves export-map-aware autofixes.

Declare repository files consumed through filesystem reads, subprocess targets, content discovery, or generated assets in `workspace_inputs.json`:

- `owner` names the task's workspace directory. `entry_points` names the scripts or tests that consume the inputs.
- `inputs` lists repository-relative paths or globs. Include discovered content and assets that static imports cannot represent.
- `dependencies` names prerequisite task ids. Declare consumed generated paths in `inputs` even when the files are absent in a fresh checkout.
- `kind: "test"` records files a test task reads from disk. `pnpm test:run --changed` and the integration runner use `entry_points` to select tests affected by a changed input. A test that names the file with `new URL('<path>', import.meta.url)` needs no task: the import graph follows that reference. Add a task for a module that builds the path another way. `clickhouse:test` lists `pack_tables.ts` and `core_workflows_view.ts`, which find frame packs from a computed directory. `clickhouse:otel-schema-test` lists the readers of OTel table schemas. `vitest.projects.ts` adds every test-task input to `FORCE_RERUN_TRIGGERS`. A matching input runs the complete suite in direct Vitest `--changed` and watch modes.
- `kind: "build"` tasks describe the distributable. The pre-push build step skips when no changed file matches an input or `full_run_triggers` glob for `dev:distribution-snapshot` or a prerequisite task, matches an entry point, or is imported by an entry point. Name bundle entries in the build script with `new URL('<path>', import.meta.url)` or a literal `import.meta.resolve()` so the import graph reaches the bundled code. List entries named only by non-module files, such as `apps/noemata-app/src/browser/main.tsx` in `index.html`, under the task's `entry_points`.
- `full_run_triggers` lists file globs that select the complete suite in each runner. Use it for dependency metadata, test configuration, and project `setupFiles`.
- `lint_full_run_triggers` lists globs of the files that configure ESLint and Prettier. `pnpm all` lints and formats the changed files, and every file when one of these changed.
- `development_sources` lists source modules used only during development that need access to development dependencies.

The shared registry loader validates field types, owners, entry points, path boundaries, shared tools and task cycles during Nx graph construction. Add metadata when introducing a non-import dependency; arbitrary computed paths and dynamically constructed commands require review. Workspace subprocess targets are task inputs. Package dependencies name installed third-party subprocess tools, such as the profiler's Speedscope CLI. System commands such as Git and Docker remain environment requirements.

## Nx dependency graph

Run `pnpm graph:dependencies` to inspect the project graph. Export it with `pnpm graph:dependencies --file=.nx/graph.json`. Run `pnpm graph:affected --base=origin/main --head=HEAD` to list affected projects, or pass `--files=packages/docs/content/docs/index.md` to inspect a particular change.

Nx infers imports and package dependencies. The plugin at `apps/dev-cli/checks/nx_workspace_inputs.ts` reads `workspace_inputs.json` during graph construction and adds edges from each task owner to the owners of matching inputs and prerequisite tasks. Fixed package prefixes preserve edges for ignored or absent generated outputs. Filesystem globs use Nx's workspace file inventory and follow the deepest project ownership boundary.

Use a package's `nx.implicitDependencies` to add or remove project relationships that the source graph and task registry do not express. Nx applies these declarations to the combined graph. Keep task-specific file declarations in `workspace_inputs.json`; adding an Nx relationship does not add a Vitest invalidation trigger.

The graph includes development, test and generator relationships. Broad repository inputs and shared tooling can produce cycles and affect many projects. Affected projects are advisory until the check runner consumes them. `pnpm all`, TypeScript, ESLint, Prettier and Vitest retain their workspace-wide invocations. Nx task caching and Nx Cloud are not configured. Local graph data is ignored under `.nx/` in each worktree.

## Templates

There are some package templates that can be copied over and modified when creating a new package.

- `template-browser`: a package that ONLY contains browser code (with access to browser globals).
- `template-node`: a package that ONLY contains server code (with access to Node.js globals).
- `template-shared`: a package that ONLY contains code that can be executed on both the browser and the server (with access to only globals that are **shared** between browser and Node.js)
- `template-mixed`: a package that contains browser, server and shared code.

After copying over and changing the package name, make sure to run `pnpm i` from the root directory.
