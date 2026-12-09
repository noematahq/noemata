import path from 'node:path';
import { DependencyType, type CreateDependencies, type ImplicitDependency } from '@nx/devkit';
import { readWorkspaceInputs } from './workspace_inputs.ts';

/** Adds non-import task inputs and prerequisite owners to Nx's project graph. */
export const createDependencies: CreateDependencies = (_options, context) => {
  const projects = Object.entries(context.projects).map(([name, project]) => ({
    name,
    root: project.root === '' ? '.' : project.root,
    files: context.fileMap.projectFileMap[name] ?? [],
  }));
  const roots = [...projects].sort((a, b) => b.root.length - a.root.length);
  const owners = new Map(projects.map((project) => [project.root, project.name]));
  const inputs = readWorkspaceInputs(context.workspaceRoot, owners);
  const tasks = new Map(inputs.tasks.map((task) => [task.id, task]));
  const edges = new Map<string, ImplicitDependency>();
  const add = (source: string, target: string): void => {
    if (source !== target) {
      edges.set(`${source}:${target}`, { source, target, type: DependencyType.implicit });
    }
  };
  for (const task of inputs.tasks) {
    const source = owners.get(task.owner)!;
    for (const id of task.dependencies) {
      const prerequisite = tasks.get(id)!;
      add(source, owners.get(prerequisite.owner)!);
    }
    for (const input of task.inputs) {
      // A fixed package prefix retains edges for ignored or absent build outputs.
      const prefix = input.split(/[?*[{]/, 1)[0]!;
      const prefixOwner = roots.find(
        (project) =>
          (project.root === '.' && prefix === input) ||
          (project.root !== '.' &&
            (prefix === project.root || prefix.startsWith(`${project.root}/`))),
      );
      if (prefixOwner !== undefined) {
        add(source, prefixOwner.name);
      }
      for (const project of projects) {
        if (project.files.some(({ file }) => path.matchesGlob(file, input))) {
          add(source, project.name);
        }
      }
    }
  }
  return [...edges.values()].sort((a, b) =>
    `${a.source}:${a.target}`.localeCompare(`${b.source}:${b.target}`),
  );
};
