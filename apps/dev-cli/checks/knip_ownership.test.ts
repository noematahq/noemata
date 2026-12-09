import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const rootDir = path.resolve(import.meta.dirname, '../../..');

it('uses Knip to check nested production imports, resolution calls, subprocesses and exposed types', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'noemata-knip-ownership-'));
  const write = (file: string, content: string): void => {
    const target = path.join(directory, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  };
  try {
    write(
      'package.json',
      JSON.stringify({
        name: 'root',
        private: true,
        workspaces: ['packages/*', 'packages/content/*'],
        devDependencies: { 'root-only': '*' },
      }),
    );
    write(
      'packages/content/package.json',
      JSON.stringify({ name: 'content', dependencies: { 'root-only': '*' } }),
    );
    write(
      'packages/content/consumer/package.json',
      JSON.stringify({
        name: 'consumer',
        exports: { './*': './src/*' },
        types: './types/index.d.ts',
        devDependencies: { 'dev-only': '*' },
      }),
    );
    for (const dependency of [
      'root-only',
      'dev-only',
      'missing-reexport',
      'missing-dynamic',
      'missing-resolve',
      'missing-types',
      'missing-tool',
    ]) {
      write(
        `node_modules/${dependency}/package.json`,
        JSON.stringify({
          name: dependency,
          exports: './index.ts',
          bin: dependency === 'missing-tool' ? { 'ownership-tool': './index.ts' } : undefined,
        }),
      );
      write(
        `node_modules/${dependency}/index.ts`,
        'export interface Shape { value: string }; export const value = 1;',
      );
    }
    write(
      'packages/content/consumer/src/index.ts',
      `
      import 'root-only';
      import 'dev-only';
      export { value } from 'missing-reexport';
      export type { Shape } from 'missing-types';
      import('missing-dynamic');
      import.meta.resolve('missing-resolve');
      import { execFile } from 'node:child_process';
      execFile('ownership-tool', []);
    `,
    );
    write(
      'packages/content/consumer/types/index.d.ts',
      "export type { Shape } from 'missing-types';",
    );
    write('packages/content/consumer/src/index.test.ts', "import 'vitest'; import 'test-only';");
    const result = spawnSync(
      process.execPath,
      [
        path.join(rootDir, 'node_modules/knip/bin/knip.js'),
        '--directory',
        directory,
        '--config',
        path.join(rootDir, 'knip.ts'),
        '--strict',
        '--include',
        'unlisted,binaries',
        '--reporter',
        'json',
        '--no-progress',
      ],
      { encoding: 'utf8' },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout) as {
      issues: Array<{
        file: string;
        unlisted: Array<{ name: string }>;
        binaries: Array<{ name: string }>;
      }>;
    };
    expect(
      report.issues
        .sort((a, b) => a.file.localeCompare(b.file))
        .map((issue) => ({
          file: issue.file,
          dependencies: issue.unlisted.map((dependency) => dependency.name).sort(),
          binaries: issue.binaries.map((binary) => binary.name).sort(),
        })),
    ).toEqual([
      {
        file: 'packages/content/consumer/src/index.ts',
        dependencies: [
          'dev-only',
          'missing-dynamic',
          'missing-reexport',
          'missing-resolve',
          'root-only',
        ],
        binaries: ['ownership-tool'],
      },
      {
        file: 'packages/content/consumer/types/index.d.ts',
        dependencies: ['missing-types'],
        binaries: [],
      },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
