import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildImportGraph, type ImportGraph } from './import_graph.ts';
import { FIXTURE_PACKAGE_GLOBS, useFixtureWorkspace } from './testing/fixture_workspace.ts';

const FILES: Record<string, string> = {
  'packages/alpha/package.json': JSON.stringify({
    name: '@fixture/alpha',
    exports: { '.': './src/index.ts', './*.ts': './src/*.ts', './deep/*': './src/deep/*' },
  }),
  'packages/alpha/src/index.ts': `export { value } from './value.ts';`,
  'packages/alpha/src/value.ts': `export const value = 1;`,
  'packages/alpha/src/types.ts': `export interface Shape { size: number }`,
  'packages/alpha/src/deep/leaf.ts': `export const leaf = 1;`,
  'apps/beta/package.json': JSON.stringify({ name: '@fixture/beta' }),
  'apps/beta/src/consumer.ts': [
    `import { value } from '@fixture/alpha/value.ts';`,
    `import type { Shape } from '@fixture/alpha/types.ts';`,
    `import { describe } from 'vitest';`,
    `export const load = () => import('@fixture/alpha/deep/leaf.ts');`,
  ].join('\n'),
  'apps/beta/src/consumer.test.ts': `import './consumer.ts';`,
  'apps/beta/src/broken.test.ts': `import '@fixture/alpha/missing.ts';`,
  'apps/beta/data/rows.json': `[]`,
  'apps/beta/data/nested/more.json': `[]`,
  'apps/beta/src/worker.ts': `import { value } from '@fixture/alpha/value.ts';`,
  'apps/beta/src/reads_urls.ts': [
    `export const rows = new URL('../data/rows.json', import.meta.url);`,
    `export const worker = new URL('./worker.ts', import.meta.url);`,
    `export const missing = new URL('../data/missing.json', import.meta.url);`,
    `export const remote = new URL('https://example.com/data.json');`,
  ].join('\n'),
  'apps/beta/src/reads_urls.test.ts': `import './reads_urls.ts';`,
  'apps/beta/src/resolves.test.ts': [
    `const worker = import.meta.resolve('./worker.ts');`,
    `const leaf = import.meta.resolve('@fixture/alpha/deep/leaf.ts');`,
    `const missing = import.meta.resolve('@fixture/alpha/missing.ts');`,
    `const external = import.meta.resolve('vitest/package.json');`,
  ].join('\n'),
  'apps/beta/src/reads_directory.test.ts': [
    `const data = new URL('../data/', import.meta.url);`,
    `const packageRoot = new URL('..', import.meta.url);`,
  ].join('\n'),
};

const workspaceRoot = useFixtureWorkspace(FILES);

/** The importers of `file` as sorted workspace-relative paths, without `file`. */
function importers(graph: ImportGraph, file: string, typeOnlyImports: boolean): string[] {
  const start = path.join(workspaceRoot(), file);
  return [...graph.importersOf([start], { typeOnlyImports, depth: 'transitive' })]
    .filter((importer) => importer !== start)
    .map((importer) => path.relative(workspaceRoot(), importer))
    .sort();
}

function build(entries: string[]): ImportGraph {
  return buildImportGraph({
    workspace: { rootDir: workspaceRoot(), packageGlobs: FIXTURE_PACKAGE_GLOBS },
    entries: entries.map((entry) => path.join(workspaceRoot(), entry)),
  });
}

describe('buildImportGraph', () => {
  it('follows run-time imports from the entries, directly and through other modules', () => {
    const graph = build(['apps/beta/src/consumer.test.ts']);

    expect({
      direct: importers(graph, 'apps/beta/src/consumer.ts', false),
      packageExport: importers(graph, 'packages/alpha/src/value.ts', false),
      dynamicImport: importers(graph, 'packages/alpha/src/deep/leaf.ts', false),
      unimported: importers(graph, 'packages/alpha/src/index.ts', false),
      unresolved: graph.unresolved,
    }).toEqual({
      direct: ['apps/beta/src/consumer.test.ts'],
      packageExport: ['apps/beta/src/consumer.test.ts', 'apps/beta/src/consumer.ts'],
      dynamicImport: ['apps/beta/src/consumer.test.ts', 'apps/beta/src/consumer.ts'],
      unimported: [],
      unresolved: [],
    });
  });

  it('follows type-only imports on request', () => {
    const graph = build(['apps/beta/src/consumer.test.ts']);

    expect({
      runTime: importers(graph, 'packages/alpha/src/types.ts', false),
      withTypes: importers(graph, 'packages/alpha/src/types.ts', true),
    }).toEqual({
      runTime: [],
      withTypes: ['apps/beta/src/consumer.test.ts', 'apps/beta/src/consumer.ts'],
    });
  });

  it('reports workspace imports that name no file', () => {
    expect(build(['apps/beta/src/broken.test.ts']).unresolved).toEqual([
      {
        specifier: '@fixture/alpha/missing.ts',
        importer: path.join(workspaceRoot(), 'apps/beta/src/broken.test.ts'),
      },
    ]);
  });

  it('follows files named by `new URL`, including module files', () => {
    const graph = build(['apps/beta/src/reads_urls.test.ts']);

    expect({
      dataFile: importers(graph, 'apps/beta/data/rows.json', false),
      workerModule: importers(graph, 'apps/beta/src/worker.ts', false),
      importedByWorker: importers(graph, 'packages/alpha/src/value.ts', false),
      missing: importers(graph, 'apps/beta/data/missing.json', false),
      unresolved: graph.unresolved,
    }).toEqual({
      dataFile: ['apps/beta/src/reads_urls.test.ts', 'apps/beta/src/reads_urls.ts'],
      workerModule: ['apps/beta/src/reads_urls.test.ts', 'apps/beta/src/reads_urls.ts'],
      importedByWorker: [
        'apps/beta/src/reads_urls.test.ts',
        'apps/beta/src/reads_urls.ts',
        'apps/beta/src/worker.ts',
      ],
      missing: [],
      unresolved: [],
    });
  });

  it('adds edges for workspace files resolved with `import.meta.resolve`', () => {
    const graph = build(['apps/beta/src/resolves.test.ts']);

    expect({
      workerModule: importers(graph, 'apps/beta/src/worker.ts', false),
      importedByWorker: importers(graph, 'packages/alpha/src/value.ts', false),
      packageFile: importers(graph, 'packages/alpha/src/deep/leaf.ts', false),
      unresolved: graph.unresolved,
    }).toEqual({
      workerModule: ['apps/beta/src/resolves.test.ts'],
      importedByWorker: ['apps/beta/src/resolves.test.ts', 'apps/beta/src/worker.ts'],
      packageFile: ['apps/beta/src/resolves.test.ts'],
      unresolved: [],
    });
  });

  it('follows files below a URL directory, unless that directory contains the module', () => {
    const graph = build(['apps/beta/src/reads_directory.test.ts']);

    expect({
      file: importers(graph, 'apps/beta/data/rows.json', false),
      nested: importers(graph, 'apps/beta/data/nested/more.json', false),
      added: importers(graph, 'apps/beta/data/new.json', false),
      sibling: importers(graph, 'apps/beta/database.json', false),
      belowPackageRoot: importers(graph, 'apps/beta/package.json', false),
    }).toEqual({
      file: ['apps/beta/src/reads_directory.test.ts'],
      nested: ['apps/beta/src/reads_directory.test.ts'],
      added: ['apps/beta/src/reads_directory.test.ts'],
      sibling: [],
      belowPackageRoot: [],
    });
  });
});
