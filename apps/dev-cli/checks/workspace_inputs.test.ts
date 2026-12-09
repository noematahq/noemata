import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DependencyOwnershipError } from './dependency_errors.ts';
import {
  parseWorkspaceInputs,
  readWorkspaceInputs,
  type WorkspaceInputs,
} from './workspace_inputs.ts';

const inputs: WorkspaceInputs = {
  development_sources: [],
  full_run_triggers: [],
  lint_full_run_triggers: [],
  shared_dev_dependencies: ['vitest'],
  tasks: [],
};
const root = { name: 'root', devDependencies: { vitest: 'catalog:' } };
const temporaryDirs: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});
function fixture(files: Record<string, string>): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'noemata-inputs-'));
  temporaryDirs.push(directory);
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(directory, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return directory;
}
function validate(
  directory: string,
  projects: ReadonlyMap<string, string>,
  registry: WorkspaceInputs,
): string[] {
  writeFileSync(path.join(directory, 'workspace_inputs.json'), JSON.stringify(registry));
  try {
    readWorkspaceInputs(directory, projects);
    return [];
  } catch (error) {
    if (!DependencyOwnershipError.is(error)) {
      throw error;
    }
    return error.message.split('\n');
  }
}

describe('non-import dependencies', () => {
  it('rejects malformed field types before using the registry', () => {
    expect(() =>
      parseWorkspaceInputs({ ...inputs, tasks: [{ id: 'broken', kind: 'unknown' }] }),
    ).toThrow(DependencyOwnershipError);
    expect(() => parseWorkspaceInputs({ ...inputs, shared_dev_dependencies: 'vitest' })).toThrow(
      'shared_dev_dependencies must be an array of strings.',
    );
    expect(() =>
      parseWorkspaceInputs({
        ...inputs,
        tasks: [
          { id: 'broken', kind: 'build', owner: 'packages/owner', entry_points: [42], inputs: [] },
        ],
      }),
    ).toThrow('entry_points must be a nonempty string.');
  });

  it('validates producers, ownership, paths and cycles without requiring generated outputs to exist', () => {
    const directory = fixture({
      'package.json': JSON.stringify(root),
      'packages/owner/build.ts': '',
      'packages/other/build.ts': '',
    });
    const packages = [
      { directory: '.', manifest: root },
      { directory: 'packages/owner', manifest: { name: 'owner' } },
      { directory: 'packages/other', manifest: { name: 'other' } },
    ];
    const registry = parseWorkspaceInputs({
      ...inputs,
      tasks: [
        {
          id: 'generate',
          owner: 'packages/owner',
          kind: 'generated',
          entry_points: ['packages/owner/build.ts'],
          inputs: [],
        },
        {
          id: 'build',
          owner: 'packages/other',
          kind: 'build',
          entry_points: ['packages/other/build.ts'],
          inputs: ['packages/other/generated/**'],
          dependencies: ['generate'],
        },
      ],
    });
    expect(
      validate(
        directory,
        new Map(packages.map((pkg) => [pkg.directory, pkg.manifest.name])),
        registry,
      ),
    ).toEqual([]);
    registry.tasks[0]!.dependencies = ['build', 'missing'];
    registry.tasks[1]!.owner = 'packages/missing';
    registry.tasks[1]!.inputs = ['../outside/**'];
    registry.tasks.push({
      id: 'empty',
      owner: 'packages/owner',
      kind: 'generated',
      entry_points: [],
      inputs: [],
      dependencies: [],
    });
    registry.tasks.push({
      id: 'absent',
      owner: 'packages/owner',
      kind: 'test',
      entry_points: ['packages/owner/missing.ts'],
      inputs: [],
      dependencies: [],
    });
    expect(
      validate(
        directory,
        new Map(packages.map((pkg) => [pkg.directory, pkg.manifest.name])),
        registry,
      ),
    ).toEqual([
      'generate: unknown task dependency missing.',
      'build: unknown owner packages/missing.',
      'build: entry point packages/other/build.ts belongs to another package.',
      'build: ../outside/** must be repository-relative.',
      'empty: declare at least one entry point.',
      'absent: missing entry point packages/owner/missing.ts.',
      'Task dependency cycle at generate.',
    ]);
  });

  it('rejects duplicated task ids and shared workspace or undeclared tools', () => {
    const registry: WorkspaceInputs = {
      ...inputs,
      shared_dev_dependencies: ['owner', 'missing'],
      tasks: [
        {
          id: 'duplicate',
          owner: '.',
          kind: 'test',
          entry_points: ['test.ts'],
          inputs: [],
          dependencies: [],
        },
        {
          id: 'duplicate',
          owner: '.',
          kind: 'test',
          entry_points: ['test.ts'],
          inputs: [],
          dependencies: [],
        },
      ],
    };
    const directory = fixture({
      'test.ts': '',
      'package.json': JSON.stringify({ name: 'root', devDependencies: { owner: 'workspace:*' } }),
    });
    expect(
      validate(
        directory,
        new Map([
          ['.', 'root'],
          ['packages/owner', 'owner'],
        ]),
        registry,
      ),
    ).toEqual([
      'Workspace dependency owner must be declared by each consumer.',
      'Shared development dependency missing must be declared at the root.',
      'Task ids must be unique.',
    ]);
  });
});
