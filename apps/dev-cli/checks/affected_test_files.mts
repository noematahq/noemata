import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { ChangedFilesError } from '@noemata/changed-files/changed_files_errors';
import {
  createAffectedFileSelector,
  type AffectedFileSelector,
  type FullRunReason,
} from '@noemata/changed-files/collect_affected_files';
import {
  collectChangedFiles,
  type ChangedFilesBase,
} from '@noemata/changed-files/collect_changed_files';
import { rootDir } from './git_state.mts';
import { readWorkspaceInputsFile, type WorkspaceTaskInputs } from './workspace_inputs.ts';

const SNAPSHOT = /^(?<dir>.*)\/__snapshots__\/(?<test>[^/]+)\.snap$/;

/** Returns the test file for a Vitest snapshot, or `undefined` for another path. */
export function snapshotTestFile(file: string): string | undefined {
  const snapshot = SNAPSHOT.exec(file)?.groups;
  return snapshot === undefined ? undefined : `${snapshot.dir}/${snapshot.test}`;
}

/**
 * Parses the value of `--changed=<ref>` or `--base=<ref>`. A plain ref compares
 * from its merge base with `HEAD`; a ref ending in `..` compares with that
 * commit's tree, as `git diff <ref>..` does.
 */
export function parseChangedBase(ref: string): ChangedFilesBase {
  return ref.endsWith('..') ? { commit: ref.slice(0, -2) } : { mergeBaseWith: ref };
}

/**
 * Returns absolute paths changed since `base` (see {@link parseChangedBase}),
 * including staged, unstaged, and untracked files. A changed Vitest snapshot
 * adds its test file. Returns `undefined` if Git cannot list the files.
 */
export function changedFiles(base: string): string[] | undefined {
  let files: string[];
  try {
    files = collectChangedFiles({ rootDir, base: parseChangedBase(base), head: null });
  } catch (error) {
    if (ChangedFilesError.is(error)) {
      return undefined;
    }
    throw error;
  }
  return [
    ...new Set(
      files.flatMap((file) => {
        const testFile = snapshotTestFile(file);
        return testFile === undefined ? [file] : [file, testFile];
      }),
    ),
  ];
}

/**
 * Returns the globs of the modules a task entry point names. A project's
 * `vitest.config.ts` names every test file of that project.
 */
export function entryPointReaders(entryPoint: string): string[] {
  if (path.posix.basename(entryPoint) !== 'vitest.config.ts') {
    return [entryPoint];
  }
  const projectDir = path.posix.dirname(entryPoint);
  return [`${projectDir}/**/*.test.{ts,tsx}`];
}

/**
 * Returns a selector for candidates affected by changed files. Workspace
 * packages come from `pnpm-workspace.yaml`; `tasks` supplies files that
 * candidates read outside their imports. File arguments and results contain
 * absolute paths.
 */
export function affectedFileSelector({
  candidates,
  fullRunTriggers,
  tasks,
}: {
  candidates: readonly string[];
  fullRunTriggers: readonly string[];
  tasks: readonly Pick<WorkspaceTaskInputs, 'inputs' | 'entry_points'>[];
}): AffectedFileSelector {
  const { packages } = parse(readFileSync(path.join(rootDir, 'pnpm-workspace.yaml'), 'utf8')) as {
    packages: string[];
  };
  return createAffectedFileSelector({
    workspace: { rootDir, packageGlobs: packages },
    candidates,
    workspaceInputs: {
      full_run_triggers: fullRunTriggers,
      tasks: tasks.map(({ inputs, entry_points }) => ({ inputs, entry_points })),
    },
    depth: 'transitive',
    typeOnlyImports: [],
  });
}

/**
 * Returns a selector for test files affected by changed files. File arguments
 * and results contain absolute paths. Test files that read disk inputs come
 * from `kind: "test"` tasks in `workspace_inputs.json`.
 */
export function affectedTestFileSelector(candidates: readonly string[]): AffectedFileSelector {
  const workspaceInputs = readWorkspaceInputsFile(rootDir);
  return affectedFileSelector({
    candidates,
    fullRunTriggers: workspaceInputs.full_run_triggers,
    tasks: workspaceInputs.tasks
      .filter((task) => task.kind === 'test')
      .map((task) => ({
        inputs: task.inputs,
        entry_points: task.entry_points.flatMap(entryPointReaders),
      })),
  });
}

/** Formats the reason an {@link AffectedFileSelector} selected every candidate. */
export function describeFullRun(all: FullRunReason): string {
  const relative = (file: string) => path.relative(rootDir, file);
  return 'trigger' in all
    ? `${relative(all.trigger)} changed`
    : `cannot resolve '${all.unresolved.specifier}' imported by ${relative(all.unresolved.importer)}`;
}

type SetupEntry = string | string[] | undefined;

/**
 * Returns absolute `globalSetup` and `setupFiles` paths for integration
 * projects that contain a file from `testFiles`.
 */
export async function integrationSetupModules(testFiles: readonly string[]): Promise<string[]> {
  const configs = globSync(
    ['packages/**/vitest.integration.config.ts', 'apps/**/vitest.integration.config.ts'],
    {
      cwd: rootDir,
      exclude: (entry) => entry === 'node_modules',
    },
  )
    .map((config) => path.join(rootDir, config))
    .filter((config) => testFiles.some((file) => file.startsWith(path.dirname(config) + path.sep)));
  const declared = await Promise.all(
    configs.map(async (config) => {
      const module = (await import(config)) as {
        default: { test?: { globalSetup?: SetupEntry; setupFiles?: SetupEntry } };
      };
      const { globalSetup, setupFiles } = module.default.test ?? {};
      return [globalSetup, setupFiles]
        .flat()
        .filter((entry) => entry !== undefined)
        .map((entry) => path.resolve(path.dirname(config), entry));
    }),
  );
  return [...new Set(declared.flat())];
}
