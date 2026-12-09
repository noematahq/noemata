---
name: writing-tests
description: Rules for writing and debugging Vitest unit tests and type tests (`*.test.ts` and `*.test_d.ts`). Covers shared worker state, `vi.mock` projects, file ordering, temporary files, Git helpers, caches, and tests that read files from disk. Use when changing tests or when a test passes alone but fails in a full run.
---

# Writing tests

`AGENTS.md` lists the test commands and standards. The `run-checks` skill explains the pre-push gate and its affected-test selection.

## Workers and module state

- `vitest.sequencer.ts` orders unit test files. Projects run in order of their slowest cached file, slowest first. A project's files with another `@vitest-environment` run after its other files. With `--sequence.shuffle` or `--sequence.shuffle.files`, files run in Vitest's random order for `--sequence.seed`.
- Files of an `isolate: false` project share module state within a worker. A test that passes alone and fails in a full run can depend on a file that ran earlier in the same worker.
- In packages with `vitest.mocks.config.ts` (`apps/noemata-cli`, `packages/command-line`, `packages/deployment`, `packages/integrations`), unit test files that call `vi.mock` or `vi.doMock` run in isolated workers under project `<name>/mocks` (`moduleMockProjects` in `@noemata/dev-config/vitest/module_mocks`). Other unit test files share workers under project `<name>` and must restore any module state they change. For the CLI, select both projects with `--project noemata --project noemata/mocks`.
- A passing unit run produces no console or stderr output. Remove output that a new test prints on success.

## Temp files and git

- Every Vitest run sets `TMPDIR` for its workers to one `noemata-test-run-*` directory under the OS temporary directory and removes that directory when the run ends (`vitest.temp_directory.ts`). Create test temp files under `os.tmpdir()`. A worker's `process.on('exit')` handler does not run, because Vitest stops fork workers with SIGTERM.
- Run test git commands with `git(cwd, ...args)` from `@noemata/dev-config/testing/git.ts`. Create test repositories under `os.tmpdir()`. The helper removes `GIT_*` variables, disables system and global config files, and sets a commit identity. Vitest also removes `GIT_*` variables before starting test workers (`vitest.git_environment.ts`).
- Git hooks in linked worktrees inherit `GIT_DIR`, which overrides the command's working directory and `-C`. An unfiltered `git init` in a pre-push hook can reinitialize the pushed repository and set `core.bare = true` in the shared config.

## Files that tests read from disk

`pnpm test:run --changed` and the pre-push gate select tests through the `@noemata/changed-files` import graph. A test that reads a file from disk, such as a frame pack, is selected for a change to that file only when the file is declared. Name it with `new URL('<path>', import.meta.url)`, list its reader as an entry point of a `kind: "test"` task in `workspace_inputs.json` that declares the file under `inputs`, or import a module that names it. "The pre-push gate" in the `run-checks` skill has the full selection rules.

## Caches

- Vitest keeps transformed modules in `node_modules/.vitest-cache`, about 175 MB per worktree after a complete unit run. A warm complete run takes about 26 s against 32 s without the cache. Delete the directory if a run does not reflect a source edit.
- Vitest workers and Node processes started by tests reuse Node's V8 code cache in `node_modules/.cache/node-compile-cache` (`vitest.compile_cache.ts`). The directory is about 90 MB after a complete unit run. Set `NODE_DISABLE_COMPILE_CACHE=1` to disable the cache.

## Type tests (Vitest + expect-type)

### Scope

- Use type tests for compile-time guarantees only.
- Name type test files `*.test_d.ts` or `*.test_d.tsx`. The type check in `pnpm all` reports a failed assertion or an unused `@ts-expect-error` as a compile error. `pnpm test:run` does not check them.

### Core rules

- Use generics, not value inference:
  - `expectTypeOf<MyType>().toEqualTypeOf<MyOtherType>();`
  - Avoid: `expectTypeOf({} as MyType).toEqualTypeOf({} as MyOtherType)`
- `toMatchTypeOf` is deprecated. Use:
  - `toExtend` for assignability checks (unions, generics, complex types).
  - `toMatchObjectType` for object shape checks (stricter on readonly, etc).
- Include both positive and negative assertions.

### Vitest example

```ts
import { expectTypeOf, test } from 'vitest';

test('path union is exact', () => {
  type Paths = '/users' | '/users/{id}';
  expectTypeOf<Paths>().toEqualTypeOf<'/users' | '/users/{id}'>();
  expectTypeOf<'/invalid'>().not.toExtend<Paths>();
});

test('object shape is compatible', () => {
  type Actual = { id: string; name: string; readonly role: 'admin' };
  expectTypeOf<Actual>().toMatchObjectType<{ id: string }>();
  expectTypeOf<Actual>().toExtend<{ id: string; name: string }>();
  expectTypeOf<{ id: string }>().not.toExtend<Actual>();
});
```

### expect-type example (standalone)

```ts
import { expectTypeOf } from 'expect-type';

type Result = { ok: true; value: number };
expectTypeOf<Result>().toMatchObjectType<{ ok: true }>();
expectTypeOf<Result>().toExtend<{ ok: true; value: number }>();
expectTypeOf<{ ok: true }>().not.toExtend<Result>();
```
