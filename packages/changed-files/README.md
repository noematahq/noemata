# @noemata/changed-files

Lists the files that changed in a Git work tree, and selects the files those
changes affect in a pnpm workspace.

## API

- `@noemata/changed-files/collect_changed_files` exports `collectChangedFiles`.
- `@noemata/changed-files/collect_affected_files` exports `createAffectedFileSelector`.
- `@noemata/changed-files/changed_files_errors` exports `ChangedFilesError`.

File arguments and results are absolute paths. Globs are relative to
`workspace.rootDir`.

## `collectChangedFiles({ rootDir, base, head })`

Returns absolute paths for files that differ between `head` and the selected
base comparison.

- `base: { mergeBaseWith: ref }` compares with the merge base of `ref` and
  `head`: files changed since the branch point.
- `base: { commit: ref }` compares with the commit itself: every file whose
  content differs between the two trees, including when `ref` is not an
  ancestor of `head`.
- `head: null` compares `HEAD`, and adds the staged, unstaged, and untracked
  files of the work tree. `base: { mergeBaseWith: 'HEAD' }` with `head: null`
  returns the uncommitted files alone.
- A rename lists the old and the new path. A deleted file is listed.
- `rootDir` is the root of the Git work tree.
- The function removes the `GIT_*` environment variables from the Git
  commands it runs. Git therefore reads the repository at `rootDir`, also
  inside a Git hook.
- It throws `ChangedFilesError` when Git cannot list the files, for example
  because `base` names no commit.

## `createAffectedFileSelector(options)`

Returns a selector function. Called with the changed files, it returns
`{ files }` with the affected candidates, or `{ all }` with the reason every
candidate is affected.

The selector builds the import graph of `options.candidates` when the first
selection needs it, then reuses that graph for later selections. Create one
selector for each candidate set. Create a new selector after workspace files
change.

A candidate is affected when:

- The candidate changed.
- The candidate imports a changed file.
- A changed file matches the `inputs` of a `workspaceInputs.tasks` entry, and
  the candidate matches one of that task's `entry_points` or imports one.

`depth: 'direct'` counts direct imports only. `depth: 'transitive'` also
counts imports through other modules.

A candidate that matches a `typeOnlyImports` glob also follows imports that
only type positions refer to.

The result is `{ all }` when a changed file matches
`workspaceInputs.full_run_triggers`, or when a relative import, workspace
package import, or `#` import cannot be resolved.

`workspaceInputs` has the shape of `workspace_inputs.json`. Pass only the tasks
that concern the candidates, such as the `kind: "test"` tasks for test files,
and the full-run triggers that apply to them.

## Import resolution

The import graph follows static imports, re-exports, and `import()` calls with
literal specifiers.

- Relative imports resolve against the importing file. The resolver tries
  `.ts`, `.tsx`, `.mts`, `.js`, `.mjs`, `/index.ts`, and `/index.tsx` in that
  order.
- Workspace package imports use the package's `exports` map with the `import`,
  `node`, and `default` conditions. `workspace.packageGlobs` lists the package
  directories.
- Query suffixes such as `?raw` are removed before resolution.
- `new URL('<literal>', import.meta.url)` adds an edge to the named file. For
  a directory target, the graph treats every file below that directory as an
  import of the module, including files added later. It ignores directories
  that contain the module and paths that do not exist.
- A template literal such as ``new URL(`../packs/${name}/index.json`, import.meta.url)``
  uses the directory in the literal prefix before the first substitution. In
  this example, the directory is `../packs/`.
- `import.meta.resolve('<literal>')` adds an edge when the specifier resolves
  to a workspace file. Unresolved specifiers do not add edges or appear in
  `unresolved`.
- Imports of packages outside the workspace do not enter the graph.

The graph does not follow `require` calls, computed `import()` calls,
`import.meta.resolve` calls whose specifier is not a literal,
`new URL` calls whose path is not a literal or a template literal,
`package.json` `imports` maps, or `tsconfig.json` `paths` mappings.

## Boundaries

The package uses `typescript` to parse modules and `picomatch` to match globs.
It reads no repository configuration and has no test-runner rules.
`apps/dev-cli/checks/affected_test_files.mts` supplies this repository's
candidates, triggers, type-test glob, and test tasks. The module maps each
changed Vitest snapshot to its test file. A task entry point that names a
project's `vitest.config.ts` matches every test file in that project.
