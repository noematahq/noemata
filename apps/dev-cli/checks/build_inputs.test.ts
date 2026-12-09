import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBuildDecider, taskClosure } from './build_inputs.mts';
import { DependencyOwnershipError } from './dependency_errors.ts';
import { rootDir } from './git_state.mts';
import type { WorkspaceTaskInputs } from './workspace_inputs.ts';

function task(id: string, dependencies: string[] = []): WorkspaceTaskInputs {
  return { id, owner: '.', kind: 'build', entry_points: [`${id}.ts`], inputs: [], dependencies };
}

describe('taskClosure', () => {
  it('returns the task and its direct and indirect prerequisites once each', () => {
    const tasks = [
      task('snapshot', ['dist']),
      task('dist', ['app', 'schema']),
      task('app', ['schema']),
      task('schema'),
      task('unrelated'),
    ];
    expect(taskClosure(tasks, 'snapshot').map(({ id }) => id)).toEqual([
      'snapshot',
      'dist',
      'app',
      'schema',
    ]);
  });

  it('throws for a task the registry does not declare', () => {
    expect(() => taskClosure([task('dist', ['missing'])], 'dist')).toThrow(
      new DependencyOwnershipError('workspace_inputs.json has no task missing.'),
    );
  });
});

describe('createBuildDecider', () => {
  const decideBuild = createBuildDecider();
  const decide = (...files: string[]) => decideBuild(files.map((file) => path.join(rootDir, file)));

  it('skips the build for files the distributable is not built from', () => {
    expect({
      none: decide(),
      unrelated: decide(
        'dev-docs/connectors-and-secrets.md',
        'apps/dev-cli/checks/pre_push_ledger.test.ts',
        'packages/frames/src/shared/store/frame_store.test.ts',
      ),
    }).toEqual({
      none: { skip: 'no file changed' },
      unrelated: { skip: 'no build input among the 3 changed files' },
    });
  });

  it('builds for a task input, and for a module that a bundle entry imports', () => {
    expect({
      input: decide('packages/docs/content/docs/index.md'),
      snapshot: decide('apps/noemata-cli/distribution_snapshot.json'),
      cliModule: decide('apps/noemata-cli/src/main.ts'),
    }).toEqual({
      input: { build: 'packages/docs/content/docs/index.md is an input of cli:dist' },
      snapshot: {
        build:
          'apps/noemata-cli/distribution_snapshot.json is an input of dev:distribution-snapshot',
      },
      cliModule: { build: 'the changes reach apps/noemata-cli/build_cli.ts' },
    });
  });
});
