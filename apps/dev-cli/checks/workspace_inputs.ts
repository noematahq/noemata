import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DependencyOwnershipError } from './dependency_errors.ts';

export type TaskKind = 'runtime' | 'development' | 'build' | 'test' | 'generated';

/** Files and subprocess targets consumed outside the static module graph. */
export interface WorkspaceTaskInputs {
  id: string;
  owner: string;
  kind: TaskKind;
  entry_points: string[];
  inputs: string[];
  dependencies: string[];
}

export interface WorkspaceInputs {
  development_sources: string[];
  shared_dev_dependencies: string[];
  /** Globs of the files whose change reruns the complete unit suite. */
  full_run_triggers: string[];
  /** Globs of the files whose change makes ESLint and Prettier check every file. */
  lint_full_run_triggers: string[];
  tasks: WorkspaceTaskInputs[];
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DependencyOwnershipError('Dependency metadata must contain objects.');
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new DependencyOwnershipError(`${field} must be a nonempty string.`);
  }
  return value;
}

function strings(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new DependencyOwnershipError(`${field} must be an array of strings.`);
  }
  return value.map((entry: unknown) => string(entry, field));
}

/** Validates the task registry's field types before using it for invalidation. */
export function parseWorkspaceInputs(value: unknown): WorkspaceInputs {
  const input = record(value);
  if (!Array.isArray(input.tasks)) {
    throw new DependencyOwnershipError('tasks must be an array.');
  }
  const kinds: readonly string[] = ['runtime', 'development', 'build', 'test', 'generated'];
  return {
    development_sources: strings(input.development_sources, 'development_sources'),
    shared_dev_dependencies: strings(input.shared_dev_dependencies, 'shared_dev_dependencies'),
    full_run_triggers: strings(input.full_run_triggers, 'full_run_triggers'),
    lint_full_run_triggers: strings(input.lint_full_run_triggers, 'lint_full_run_triggers'),
    tasks: input.tasks.map((value: unknown) => {
      const task = record(value);
      const kind = string(task.kind, 'kind');
      if (!kinds.includes(kind)) {
        throw new DependencyOwnershipError(`Unknown task kind: ${kind}.`);
      }
      return {
        id: string(task.id, 'id'),
        owner: string(task.owner, 'owner'),
        kind: kind as TaskKind,
        entry_points: strings(task.entry_points, 'entry_points'),
        inputs: strings(task.inputs, 'inputs'),
        dependencies:
          task.dependencies === undefined ? [] : strings(task.dependencies, 'dependencies'),
      };
    }),
  };
}

/** Checks task owners, paths, prerequisites and shared development tools. */
function workspaceInputIssues(
  rootDir: string,
  projects: ReadonlyMap<string, string>,
  inputs: WorkspaceInputs,
): string[] {
  const issues: string[] = [];
  const owners = new Set(projects.keys());
  const tasks = new Map(inputs.tasks.map((task) => [task.id, task]));
  const root = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    devDependencies?: Record<string, string>;
  };
  for (const dependency of inputs.shared_dev_dependencies) {
    if (!(dependency in (root.devDependencies ?? {}))) {
      issues.push(`Shared development dependency ${dependency} must be declared at the root.`);
    }
    if ([...projects.values()].includes(dependency)) {
      issues.push(`Workspace dependency ${dependency} must be declared by each consumer.`);
    }
  }
  if (tasks.size !== inputs.tasks.length) {
    issues.push('Task ids must be unique.');
  }
  for (const task of inputs.tasks) {
    if (!owners.has(task.owner)) {
      issues.push(`${task.id}: unknown owner ${task.owner}.`);
    }
    if (task.entry_points.length === 0) {
      issues.push(`${task.id}: declare at least one entry point.`);
    }
    for (const entry of task.entry_points) {
      if (task.owner !== '.' && !entry.startsWith(`${task.owner}/`)) {
        issues.push(`${task.id}: entry point ${entry} belongs to another package.`);
      }
    }
    for (const pattern of [...task.entry_points, ...task.inputs]) {
      if (path.isAbsolute(pattern) || pattern.split('/').includes('..') || pattern.includes('\\')) {
        issues.push(`${task.id}: ${pattern} must be repository-relative.`);
      }
    }
    for (const entry of task.entry_points) {
      if (globSync(entry, { cwd: rootDir }).length === 0) {
        issues.push(`${task.id}: missing entry point ${entry}.`);
      }
    }
    for (const dependency of task.dependencies) {
      if (!tasks.has(dependency)) {
        issues.push(`${task.id}: unknown task dependency ${dependency}.`);
      }
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      issues.push(`Task dependency cycle at ${id}.`);
      return;
    }
    if (visited.has(id)) {
      return;
    }
    visiting.add(id);
    for (const dependency of tasks.get(id)?.dependencies ?? []) {
      visit(dependency);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of tasks.keys()) {
    visit(id);
  }
  return issues;
}

/** Reads `workspace_inputs.json` and validates its field types. */
export function readWorkspaceInputsFile(rootDir: string): WorkspaceInputs {
  return parseWorkspaceInputs(
    JSON.parse(readFileSync(path.join(rootDir, 'workspace_inputs.json'), 'utf8')),
  );
}

/** Reads and validates non-import dependencies for Nx and workspace checks. */
export function readWorkspaceInputs(
  rootDir: string,
  projects: ReadonlyMap<string, string>,
): WorkspaceInputs {
  const inputs = readWorkspaceInputsFile(rootDir);
  const issues = workspaceInputIssues(rootDir, projects, inputs);
  if (issues.length > 0) {
    throw new DependencyOwnershipError(issues.join('\n'));
  }
  return inputs;
}
