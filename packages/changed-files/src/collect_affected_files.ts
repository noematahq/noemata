import { globSync } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import {
  buildImportGraph,
  type ImportDepth,
  type ImportGraph,
  type UnresolvedImport,
} from './import_graph.ts';
import type { Workspace } from './workspace_resolver.ts';

/** The part of `workspace_inputs.json` that {@link createAffectedFileSelector} reads. */
export interface WorkspaceInputs {
  /**
   * Globs relative to the workspace root. A changed file that matches one
   * selects every candidate.
   */
  full_run_triggers: readonly string[];
  /**
   * Files that modules read at run time without importing them. Pass only the
   * tasks that concern the candidates, such as the `kind: "test"` tasks for
   * test files.
   */
  tasks: readonly WorkspaceInputsTask[];
}

export interface WorkspaceInputsTask {
  /** Globs of the files that are read, relative to the workspace root. */
  inputs: readonly string[];
  /** Globs of the modules that read them, relative to the workspace root. */
  entry_points: readonly string[];
}

export interface AffectedFileSelectorOptions {
  workspace: Workspace;
  /** Absolute paths of the files to select from. */
  candidates: readonly string[];
  workspaceInputs: WorkspaceInputs;
  /**
   * `direct` selects the candidates that changed, that import a changed file,
   * or that import an entry point of a changed input. `transitive` also
   * selects the candidates that reach one of those through other modules.
   */
  depth: ImportDepth;
  /**
   * Globs relative to the workspace root. A candidate that matches one also
   * follows imports that only type positions refer to.
   */
  typeOnlyImports: readonly string[];
}

/** The reason an {@link AffectedFileSelector} selected every candidate. */
export type FullRunReason =
  /** The absolute path of a changed file that matched a full-run trigger. */
  | { trigger: string }
  /** An import that names no file, which leaves the import graph incomplete. */
  | { unresolved: UnresolvedImport };

/** Either every candidate, or the affected candidates as absolute paths. */
export type AffectedFiles = { all: FullRunReason } | { files: string[] };

/** Selects the candidates that the changed files, as absolute paths, affect. */
export type AffectedFileSelector = (changedFiles: readonly string[]) => AffectedFiles;

/**
 * Returns a selector for candidates affected by changed files.
 *
 * A candidate is affected when it changed or imports a changed file. A changed
 * task input also affects the candidates that are entry points of that task or
 * import one.
 *
 * The selector builds the import graph of the candidates when the first
 * selection needs it, then reuses that graph for later selections. Create one
 * selector for each candidate set. Create a new selector after workspace
 * files change.
 */
export function createAffectedFileSelector({
  workspace,
  candidates,
  workspaceInputs,
  depth,
  typeOnlyImports,
}: AffectedFileSelectorOptions): AffectedFileSelector {
  const { rootDir } = workspace;
  const relative = (file: string) => path.relative(rootDir, file).split(path.sep).join('/');
  // `dot` lets `**` cross dot-directories such as `.agents/`.
  const forcesFullRun = picomatch([...workspaceInputs.full_run_triggers], { dot: true });
  const tasks = workspaceInputs.tasks.map((task) => ({
    isInput: picomatch([...task.inputs], { dot: true }),
    entryPoints: task.entry_points,
  }));
  const followsTypeOnlyImports = picomatch([...typeOnlyImports], { dot: true });
  /** The import graph of the candidates; `null` until a selection needs it. */
  let graph: ImportGraph | null = null;

  return (changedFiles) => {
    if (changedFiles.length === 0) {
      return { files: [] };
    }
    const trigger = changedFiles.find((file) => forcesFullRun(relative(file)));
    if (trigger !== undefined) {
      return { all: { trigger } };
    }

    const changed = changedFiles.map(relative);
    const seeds = new Set(changedFiles);
    for (const task of tasks) {
      if (changed.some((file) => task.isInput(file))) {
        for (const entryPoint of globSync([...task.entryPoints], { cwd: rootDir })) {
          seeds.add(path.join(rootDir, entryPoint));
        }
      }
    }

    graph ??= buildImportGraph({ workspace, entries: candidates });
    const [unresolved] = graph.unresolved;
    if (unresolved !== undefined) {
      return { all: { unresolved } };
    }
    const affected = graph.importersOf(seeds, { typeOnlyImports: false, depth });
    const affectedThroughTypes = graph.importersOf(seeds, { typeOnlyImports: true, depth });
    return {
      files: candidates.filter((file) =>
        (followsTypeOnlyImports(relative(file)) ? affectedThroughTypes : affected).has(file),
      ),
    };
  };
}
