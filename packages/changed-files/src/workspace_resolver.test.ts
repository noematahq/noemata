import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkspaceResolver } from './workspace_resolver.ts';
import { FIXTURE_PACKAGE_GLOBS, useFixtureWorkspace } from './testing/fixture_workspace.ts';

const FILES: Record<string, string> = {
  'packages/alpha/package.json': JSON.stringify({
    name: '@fixture/alpha',
    exports: { '.': './src/index.ts', './*.ts': './src/*.ts', './deep/*': './src/deep/*' },
    imports: {
      '#hash': {
        types: './src/hash.d.ts',
        browser: './src/browser/hash.ts',
        default: './src/server/hash.ts',
      },
      '#missing': { browser: './src/browser/hash.ts', default: './src/server/missing.ts' },
    },
  }),
  'packages/alpha/src/nested/package.json': JSON.stringify({
    imports: { '#hash': './inner.ts' },
  }),
  'packages/alpha/src/nested/inner.ts': `export const inner = 1;`,
  'packages/alpha/src/nested/consumer.ts': `import '#hash';`,
  'packages/alpha/src/hash.d.ts': `export declare function hash(): string;`,
  'packages/alpha/src/browser/hash.ts': `export function hash() { return 'browser'; }`,
  'packages/alpha/src/server/hash.ts': `export function hash() { return 'server'; }`,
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
};

const workspaceRoot = useFixtureWorkspace(FILES);

describe('createWorkspaceResolver', () => {
  it('resolves relative imports and workspace package exports', () => {
    const resolve = createWorkspaceResolver({
      rootDir: workspaceRoot(),
      packageGlobs: FIXTURE_PACKAGE_GLOBS,
    });
    const importer = path.join(workspaceRoot(), 'apps/beta/src/consumer.ts');
    const resolved = (specifier: string, from = importer) => {
      const resolution = resolve(specifier, from);
      return 'files' in resolution
        ? resolution.files.map((file) => path.relative(workspaceRoot(), file)).join(', ')
        : resolution;
    };
    const alphaImporter = path.join(workspaceRoot(), 'packages/alpha/src/value.ts');

    expect({
      relative: resolved('./consumer.test.ts'),
      extensionless: resolved('./consumer'),
      loaderSuffix: resolved('./consumer.ts?raw'),
      packageRoot: resolved('@fixture/alpha'),
      packagePattern: resolved('@fixture/alpha/value.ts'),
      packageDirectoryPattern: resolved('@fixture/alpha/deep/leaf.ts'),
      missingExport: resolved('@fixture/alpha/src/value.ts'),
      missingFile: resolved('@fixture/alpha/missing.ts'),
      packageWithoutExports: resolved('@fixture/beta'),
      npmPackage: resolved('vitest'),
      scopedNpmPackage: resolved('@scope/name/sub'),
      builtin: resolved('node:fs'),
      importsWithoutMap: resolved('#internal/value.ts'),
      importsMap: resolved('#hash', alphaImporter),
      importsMissingTarget: resolved('#missing', alphaImporter),
      importsUnknownKey: resolved('#other', alphaImporter),
      importsNearestManifest: resolved(
        '#hash',
        path.join(workspaceRoot(), 'packages/alpha/src/nested/consumer.ts'),
      ),
    }).toEqual({
      relative: 'apps/beta/src/consumer.test.ts',
      extensionless: 'apps/beta/src/consumer.ts',
      loaderSuffix: 'apps/beta/src/consumer.ts',
      packageRoot: 'packages/alpha/src/index.ts',
      packagePattern: 'packages/alpha/src/value.ts',
      packageDirectoryPattern: 'packages/alpha/src/deep/leaf.ts',
      missingExport: { unresolved: true },
      missingFile: { unresolved: true },
      packageWithoutExports: { unresolved: true },
      npmPackage: { external: true },
      scopedNpmPackage: { external: true },
      builtin: { external: true },
      importsWithoutMap: { unresolved: true },
      importsMap: 'packages/alpha/src/browser/hash.ts, packages/alpha/src/server/hash.ts',
      importsMissingTarget: { unresolved: true },
      importsUnknownKey: { unresolved: true },
      importsNearestManifest: 'packages/alpha/src/nested/inner.ts',
    });
  });
});
