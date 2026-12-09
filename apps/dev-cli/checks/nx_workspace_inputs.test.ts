import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { CreateDependenciesContext, ProjectConfiguration } from '@nx/devkit';
import { DependencyOwnershipError } from './dependency_errors.ts';
import { createDependencies } from './nx_workspace_inputs.ts';

const temporaryDirs: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function context(
  tasks: Array<{ entry_points?: string[] } & Record<string, unknown>>,
  files: Record<string, string[]>,
): CreateDependenciesContext {
  const workspaceRoot = mkdtempSync(path.join(os.tmpdir(), 'noemata-nx-inputs-'));
  temporaryDirs.push(workspaceRoot);
  writeFileSync(path.join(workspaceRoot, 'package.json'), '{}');
  writeInputs(workspaceRoot, tasks);
  const projects: Record<string, ProjectConfiguration> = {
    root: { root: '.' },
    consumer: { root: 'apps/consumer' },
    producer: { root: 'apps/producer' },
    docs: { root: 'packages/docs' },
    nested: { root: 'packages/docs/nested' },
  };
  const fileMap = {
    nonProjectFiles: [],
    projectFileMap: Object.fromEntries(
      Object.entries(files).map(([name, paths]) => [
        name,
        paths.map((file) => ({ file, hash: 'fixture' })),
      ]),
    ),
  };
  return {
    workspaceRoot,
    projects,
    externalNodes: {},
    nxJsonConfiguration: {},
    fileMap,
    filesToProcess: { nonProjectFiles: [], projectFileMap: {} },
  };
}

function writeInputs(
  workspaceRoot: string,
  tasks: Array<{ entry_points?: string[] } & Record<string, unknown>>,
): void {
  for (const task of tasks) {
    for (const entry of task.entry_points ?? []) {
      const file = path.join(workspaceRoot, entry);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '');
    }
  }
  writeFileSync(
    path.join(workspaceRoot, 'workspace_inputs.json'),
    JSON.stringify({
      development_sources: [],
      shared_dev_dependencies: [],
      full_run_triggers: [],
      lint_full_run_triggers: [],
      tasks,
    }),
  );
}

it('includes content globs, absent outputs, prerequisites and root files without self edges', async () => {
  const fixture = context(
    [
      {
        id: 'consumer',
        owner: 'apps/consumer',
        kind: 'test',
        entry_points: ['apps/consumer/test.ts'],
        inputs: [
          'packages/*/content/**/*.{md,yml}',
          'apps/producer/.build/**',
          'packages/docs/nested/missing.md',
          'apps/consumer/src/**',
          'LICENSE',
        ],
        dependencies: ['generate'],
      },
      {
        id: 'generate',
        owner: 'apps/producer',
        kind: 'generated',
        entry_points: ['apps/producer/generate.ts'],
        inputs: [],
      },
    ],
    {
      consumer: ['apps/consumer/src/run.ts'],
      docs: ['packages/docs/content/a.md', 'packages/docs/content/b.yml'],
      nested: ['packages/docs/nested/source.ts'],
    },
  );
  expect(await createDependencies(undefined, fixture)).toEqual([
    { source: 'consumer', target: 'docs', type: 'implicit' },
    { source: 'consumer', target: 'nested', type: 'implicit' },
    { source: 'consumer', target: 'producer', type: 'implicit' },
    { source: 'consumer', target: 'root', type: 'implicit' },
  ]);
});

it('rereads registry changes even when Nx reports no changed source files', async () => {
  const fixture = context([], {});
  expect(await createDependencies(undefined, fixture)).toEqual([]);
  writeInputs(fixture.workspaceRoot, [
    {
      id: 'consumer',
      owner: 'apps/consumer',
      kind: 'runtime',
      entry_points: ['apps/consumer/run.ts'],
      inputs: ['packages/docs/content/**'],
    },
  ]);
  expect(await createDependencies(undefined, fixture)).toEqual([
    { source: 'consumer', target: 'docs', type: 'implicit' },
  ]);
});

it.each([
  { owner: 'apps/missing', dependencies: [], message: 'unknown owner' },
  { owner: 'apps/consumer', dependencies: ['missing'], message: 'unknown task dependency' },
])(
  'rejects invalid owners and prerequisites: $message',
  async ({ owner, dependencies, message }) => {
    const fixture = context(
      [
        {
          id: 'consumer',
          owner,
          dependencies,
          kind: 'runtime',
          entry_points: ['run.ts'],
          inputs: [],
        },
      ],
      {},
    );
    try {
      await createDependencies(undefined, fixture);
      expect.fail('Expected dependency metadata to fail validation.');
    } catch (error) {
      expect(DependencyOwnershipError.is(error)).toBe(true);
      expect(error).toHaveProperty('message', expect.stringContaining(message));
    }
  },
);
