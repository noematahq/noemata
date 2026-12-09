import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAffectedFileSelector,
  type AffectedFileSelector,
  type AffectedFileSelectorOptions,
  type FullRunReason,
  type WorkspaceInputsTask,
} from './collect_affected_files.ts';
import type { ImportDepth } from './import_graph.ts';
import { FIXTURE_PACKAGE_GLOBS, useFixtureWorkspace } from './testing/fixture_workspace.ts';

const FILES: Record<string, string> = {
  'packages/alpha/package.json': JSON.stringify({
    name: '@fixture/alpha',
    exports: { './*.ts': './src/*.ts' },
  }),
  'packages/alpha/src/value.ts': `export const value = 1;`,
  'packages/alpha/src/value.test.ts': `import './value.ts';`,
  'packages/alpha/src/types.ts': `export interface Shape { size: number }`,
  'packages/alpha/src/types.test_d.ts': `import type { Shape } from './types.ts';`,
  'packages/alpha/src/reads_data.ts': `export const read = () => 'data/input.json';`,
  'packages/alpha/src/reads_data.test.ts': `import './reads_data.ts';`,
  'packages/alpha/data/input.json': `{}`,
  'apps/beta/package.json': JSON.stringify({ name: '@fixture/beta' }),
  'apps/beta/src/consumer.ts': [
    `import { value } from '@fixture/alpha/value.ts';`,
    `import type { Shape } from '@fixture/alpha/types.ts';`,
  ].join('\n'),
  'apps/beta/src/consumer.test.ts': `import './consumer.ts';`,
  'apps/beta/src/standalone.test.ts': `export {};`,
  'apps/beta/src/broken.spec.ts': `import '@fixture/alpha/missing.ts';`,
};

const SPECS = Object.keys(FILES).filter((file) => /\.test(_d)?\.ts$/.test(file));

const workspaceRoot = useFixtureWorkspace(FILES);

/** Selector options over the fixture workspace, with workspace-relative candidates. */
function selectorOptions(
  tasks: WorkspaceInputsTask[] = [],
  candidates: string[] = SPECS,
  depth: ImportDepth = 'transitive',
): AffectedFileSelectorOptions {
  return {
    workspace: { rootDir: workspaceRoot(), packageGlobs: FIXTURE_PACKAGE_GLOBS },
    candidates: candidates.map((file) => path.join(workspaceRoot(), file)),
    workspaceInputs: { full_run_triggers: ['**/package.json', '**/src/testing/**'], tasks },
    depth,
    typeOnlyImports: ['**/*.test_d.ts'],
  };
}

/** The selection of a selector for workspace-relative `changed` files, as relative paths. */
function selectWith(
  selector: AffectedFileSelector,
  changed: string[],
): string[] | { all: FullRunReason } {
  const affected = selector(changed.map((file) => path.join(workspaceRoot(), file)));
  return 'all' in affected
    ? affected
    : affected.files.map((file) => path.relative(workspaceRoot(), file));
}

/** The selection for workspace-relative `changed` files, as relative paths. */
function select(
  changed: string[],
  tasks: WorkspaceInputsTask[] = [],
  candidates: string[] = SPECS,
  depth: ImportDepth = 'transitive',
): string[] | { all: FullRunReason } {
  return selectWith(createAffectedFileSelector(selectorOptions(tasks, candidates, depth)), changed);
}

describe('createAffectedFileSelector', () => {
  it('selects the candidates that import a changed module', () => {
    expect({
      module: select(['packages/alpha/src/value.ts']),
      testFile: select(['apps/beta/src/standalone.test.ts']),
      unimported: select(['packages/alpha/README.md']),
      nothing: select([]),
    }).toEqual({
      module: ['packages/alpha/src/value.test.ts', 'apps/beta/src/consumer.test.ts'],
      testFile: ['apps/beta/src/standalone.test.ts'],
      unimported: [],
      nothing: [],
    });
  });

  it('follows type-only imports for the candidates that `typeOnlyImports` matches', () => {
    expect(select(['packages/alpha/src/types.ts'])).toEqual(['packages/alpha/src/types.test_d.ts']);
  });

  it('selects every candidate for a full-run trigger and names the file', () => {
    expect({
      manifest: select(['apps/beta/package.json', 'packages/alpha/src/value.ts']),
      helper: select(['apps/beta/src/testing/render.ts']),
    }).toEqual({
      manifest: { all: { trigger: path.join(workspaceRoot(), 'apps/beta/package.json') } },
      helper: { all: { trigger: path.join(workspaceRoot(), 'apps/beta/src/testing/render.ts') } },
    });
  });

  it('selects the entry points of a changed task input and the candidates that import them', () => {
    const changed = ['packages/alpha/data/input.json'];
    const inputs = ['packages/alpha/data/**'];
    expect({
      undeclared: select(changed),
      module: select(changed, [{ inputs, entry_points: ['packages/alpha/src/reads_data.ts'] }]),
      glob: select(changed, [{ inputs, entry_points: ['apps/beta/src/*.test.ts'] }]),
      otherInput: select(changed, [
        { inputs: ['apps/**'], entry_points: ['packages/alpha/src/reads_data.ts'] },
      ]),
    }).toEqual({
      undeclared: [],
      module: ['packages/alpha/src/reads_data.test.ts'],
      glob: ['apps/beta/src/consumer.test.ts', 'apps/beta/src/standalone.test.ts'],
      otherInput: [],
    });
  });

  it('stops at direct importers for depth `direct`', () => {
    const sources = Object.keys(FILES).filter((file) => file.endsWith('.ts'));
    const changed = ['packages/alpha/src/value.ts'];
    const withoutBroken = sources.filter((file) => !file.endsWith('broken.spec.ts'));
    expect({
      direct: select(changed, [], withoutBroken, 'direct'),
      transitive: select(changed, [], withoutBroken, 'transitive'),
      directInput: select(
        ['packages/alpha/data/input.json'],
        [{ inputs: ['packages/alpha/data/**'], entry_points: ['packages/alpha/src/value.ts'] }],
        withoutBroken,
        'direct',
      ),
    }).toEqual({
      direct: [
        'packages/alpha/src/value.ts',
        'packages/alpha/src/value.test.ts',
        'apps/beta/src/consumer.ts',
      ],
      transitive: [
        'packages/alpha/src/value.ts',
        'packages/alpha/src/value.test.ts',
        'apps/beta/src/consumer.ts',
        'apps/beta/src/consumer.test.ts',
      ],
      directInput: [
        'packages/alpha/src/value.ts',
        'packages/alpha/src/value.test.ts',
        'apps/beta/src/consumer.ts',
      ],
    });
  });

  it('selects every candidate when a workspace import cannot be resolved', () => {
    expect(
      select(['packages/alpha/src/value.ts'], [], [...SPECS, 'apps/beta/src/broken.spec.ts']),
    ).toEqual({
      all: {
        unresolved: {
          specifier: '@fixture/alpha/missing.ts',
          importer: path.join(workspaceRoot(), 'apps/beta/src/broken.spec.ts'),
        },
      },
    });
  });

  it('selects from the import graph that its first selection built', () => {
    const selector = createAffectedFileSelector(selectorOptions());
    const changed = ['packages/alpha/src/value.ts'];
    const standalone = path.join(workspaceRoot(), 'apps/beta/src/standalone.test.ts');
    selectWith(selector, changed);
    writeFileSync(standalone, `import '@fixture/alpha/value.ts';`);
    try {
      expect({
        kept: selectWith(selector, changed),
        rebuilt: select(changed),
      }).toEqual({
        kept: ['packages/alpha/src/value.test.ts', 'apps/beta/src/consumer.test.ts'],
        rebuilt: [
          'packages/alpha/src/value.test.ts',
          'apps/beta/src/consumer.test.ts',
          'apps/beta/src/standalone.test.ts',
        ],
      });
    } finally {
      writeFileSync(standalone, FILES['apps/beta/src/standalone.test.ts']!);
    }
  });
});
