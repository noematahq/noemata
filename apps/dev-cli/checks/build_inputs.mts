import { globSync } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';
import { affectedFileSelector, describeFullRun } from './affected_test_files.mts';
import { DependencyOwnershipError } from './dependency_errors.ts';
import { rootDir } from './git_state.mts';
import { readWorkspaceInputsFile, type WorkspaceTaskInputs } from './workspace_inputs.ts';

/** The task the pre-push build step runs: build the distributable and record its snapshot. */
const BUILD_STEP_TASK = 'dev:distribution-snapshot';

/** Whether the build step builds, and the reason it prints. */
export type BuildDecision = { build: string } | { skip: string };

/**
 * Returns the task `id` and every task it depends on, directly or through
 * other tasks. Throws {@link DependencyOwnershipError} when `id` or a
 * dependency names no task.
 */
export function taskClosure(
  tasks: readonly WorkspaceTaskInputs[],
  id: string,
): WorkspaceTaskInputs[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const closure = new Map<string, WorkspaceTaskInputs>();
  const visit = (taskId: string): void => {
    if (closure.has(taskId)) {
      return;
    }
    const task = byId.get(taskId);
    if (task === undefined) {
      throw new DependencyOwnershipError(`workspace_inputs.json has no task ${taskId}.`);
    }
    closure.set(taskId, task);
    task.dependencies.forEach(visit);
  };
  visit(id);
  return [...closure.values()];
}

/** Decides whether the changed files, as absolute paths, require the build. */
export type BuildDecider = (changed: readonly string[]) => BuildDecision;

/**
 * Returns a {@link BuildDecider} for the build tasks: {@link BUILD_STEP_TASK}
 * and its prerequisites in `workspace_inputs.json`.
 *
 * A changed file requires the build when it matches a task's `inputs` or
 * `full_run_triggers`, when it is a task's entry point, or when an entry point
 * imports it. The build scripts name their bundle entries with `new URL()` or
 * `import.meta.resolve()`, so the import graph reaches the bundled code. An
 * import that cannot be resolved also requires the build. The decider builds
 * the import graph of the entry points in the first decision that needs it.
 */
export function createBuildDecider(): BuildDecider {
  const workspaceInputs = readWorkspaceInputsFile(rootDir);
  const tasks = taskClosure(workspaceInputs.tasks, BUILD_STEP_TASK);
  const relative = (file: string) => path.relative(rootDir, file).split(path.sep).join('/');
  const taskInputs = tasks.map((task) => ({
    id: task.id,
    isInput: picomatch([...task.inputs, ...task.entry_points], { dot: true }),
  }));
  const selectAffected = affectedFileSelector({
    candidates: globSync(
      tasks.flatMap((task) => task.entry_points),
      { cwd: rootDir },
    ).map((file) => path.join(rootDir, file)),
    fullRunTriggers: workspaceInputs.full_run_triggers,
    tasks,
  });

  return (changed) => {
    if (changed.length === 0) {
      return { skip: 'no file changed' };
    }
    // Fast path with a more specific reason: the selector selects these entry
    // points as well, after building the import graph.
    for (const task of taskInputs) {
      const input = changed.find((file) => task.isInput(relative(file)));
      if (input !== undefined) {
        return { build: `${relative(input)} is an input of ${task.id}` };
      }
    }
    const affected = selectAffected(changed);
    if ('all' in affected) {
      return { build: describeFullRun(affected.all) };
    }
    if (affected.files.length > 0) {
      return { build: `the changes reach ${affected.files.map(relative).join(', ')}` };
    }
    const files = changed.length === 1 ? 'file' : 'files';
    return { skip: `no build input among the ${changed.length} changed ${files}` };
  };
}
