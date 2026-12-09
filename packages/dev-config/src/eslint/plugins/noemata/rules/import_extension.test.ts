import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { importExtensionRule } from './import_extension.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    parser: tseslint.parser,
  },
});

function ensureDirForFile(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function writeFile(filePath: string, contents: string): void {
  ensureDirForFile(filePath);
  fs.writeFileSync(filePath, contents, 'utf8');
}

function createTempWorkspace(): { workspaceRoot: string; testFilePath: string } {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-import-ext-'));

  writeFile(
    path.join(workspaceRoot, 'pnpm-workspace.yaml'),
    ['packages:', "  - 'apps/*'", "  - 'packages/*'", "  - 'packages/integrations/*'", ''].join(
      '\n',
    ),
  );

  // Local files for relative-import testing
  const testFilePath = path.join(workspaceRoot, 'apps/app/src/test_file.ts');
  writeFile(testFilePath, `export const test = true;\n`);
  writeFile(
    path.join(workspaceRoot, 'apps/app/package.json'),
    JSON.stringify({ name: '@noemata/app' }),
  );

  writeFile(path.join(workspaceRoot, 'apps/app/src/import_extension.ts'), `export const x = 1;\n`);
  writeFile(path.join(workspaceRoot, 'apps/app/src/filename_format.ts'), `export const y = 2;\n`);
  writeFile(
    path.join(workspaceRoot, 'apps/app/src/test_types.d.ts'),
    `export interface TestTypesFixture { value: string }\n`,
  );

  // @noemata/specs package (exports without explicit extensions)
  writeFile(
    path.join(workspaceRoot, 'packages/specs/package.json'),
    JSON.stringify(
      {
        name: '@noemata/specs',
        type: 'module',
        exports: {
          './model/*': './src/shared/model/*',
          './api/*': './src/shared/api/*',
        },
      },
      null,
      2,
    ),
  );
  writeFile(
    path.join(workspaceRoot, 'packages/specs/src/shared/model/auth/auth.ts'),
    `export type AnyAuth = { kind: 'any' };\n`,
  );
  writeFile(
    path.join(workspaceRoot, 'packages/specs/src/shared/api/api.ts'),
    `export const CurrentUserSpec = {};\n`,
  );

  // @noemata/std package (exports with extension in the key)
  writeFile(
    path.join(workspaceRoot, 'packages/std/package.json'),
    JSON.stringify(
      {
        name: '@noemata/std',
        type: 'module',
        exports: {
          './server/*.ts': './src/server/*.ts',
          './*.ts': './src/shared/*.ts',
        },
      },
      null,
      2,
    ),
  );
  writeFile(
    path.join(workspaceRoot, 'packages/std/src/shared/variant.ts'),
    `export const fromExternalVariant = () => null;\n`,
  );
  writeFile(
    path.join(workspaceRoot, 'packages/std/src/server/path.ts'),
    `export function resolveRelative() { return () => undefined; }\n`,
  );

  // @noemata/cli app package (lives under apps/)
  writeFile(
    path.join(workspaceRoot, 'apps/dev-cli/package.json'),
    JSON.stringify(
      {
        name: '@noemata/dev-cli',
        type: 'module',
        exports: {
          './services/*.ts': './src/services/*.ts',
        },
      },
      null,
      2,
    ),
  );
  writeFile(
    path.join(workspaceRoot, 'apps/dev-cli/src/services/run.ts'),
    `export function runServices() {}\n`,
  );

  // A nested workspace package whose directory name differs from its package name.
  writeFile(
    path.join(workspaceRoot, 'packages/integrations/docker/package.json'),
    JSON.stringify(
      {
        name: '@noemata/integration-docker',
        exports: { '.': './src/index.ts', './settings.ts': './src/settings.ts' },
      },
      null,
      2,
    ),
  );
  writeFile(
    path.join(workspaceRoot, 'packages/integrations/docker/src/settings.ts'),
    `export interface DockerSettings {}\n`,
  );

  return { workspaceRoot, testFilePath };
}

const { workspaceRoot, testFilePath } = createTempWorkspace();

afterAll(() => {
  try {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

describe('import-extension', () => {
  it('accepts imports whose files exist', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [
        {
          code: `import workerURL from './import_extension.ts?worker&url';`,
          filename: testFilePath,
        },
        { code: `import source from './import_extension.ts?raw';`, filename: testFilePath },
        // Package imports are ignored.
        { code: `import foo from 'lodash';`, filename: testFilePath },
        { code: `import { bar } from '@noemata/std';`, filename: testFilePath },
        { code: `import type { Foo } from 'typescript';`, filename: testFilePath },
        { code: `import path from 'node:path';`, filename: testFilePath },

        // Real files that exist next to the test file with correct extensions
        {
          code: `import { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
        },
        {
          code: `import { filenameFormatRule } from './filename_format.ts';`,
          filename: testFilePath,
        },
        {
          code: `import type { TestTypesFixture } from './test_types.d.ts';`,
          filename: testFilePath,
        },
      ],
      invalid: [],
    });

    expect(true).toBe(true);
  });

  it('fixes incorrect extensions when the file resolves', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [],
      invalid: [
        // Imported as .js but file exists as .ts
        {
          code: `import { importExtensionRule } from './import_extension.js';`,
          output: `import { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Export all imported as .js but file exists as .ts
        {
          code: `export * from './filename_format.js';`,
          output: `export * from './filename_format.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Imported as .d.ts but file exists as .ts (ensure we treat .d.ts as a "full" extension)
        {
          code: `import { importExtensionRule } from './import_extension.d.ts';`,
          output: `import { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Imported as .js but file exists as .d.ts
        {
          code: `import type { TestTypesFixture } from './test_types.js';`,
          output: `import type { TestTypesFixture } from './test_types.d.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('resolves and fixes @noemata/* workspace imports', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [
        // Bare internal package imports should be ignored (no file subpath to verify here)
        { code: `import { bar } from '@noemata/std';`, filename: testFilePath },
        // Exact file mapping via exports pattern like "./server/*.ts"
        {
          code: `import type { DockerSettings } from '@noemata/integration-docker/settings.ts';`,
          filename: testFilePath,
        },
        {
          code: `import { resolveRelative } from '@noemata/std/server/path.ts';`,
          filename: testFilePath,
        },
        // App workspace packages should resolve too (apps/dev-cli)
        {
          code: `import { runServices } from '@noemata/dev-cli/services/run.ts';`,
          filename: testFilePath,
        },
      ],
      invalid: [
        // Imported as .js but file exists as .ts via @noemata/specs exports
        {
          code: `import type { AnyAuth } from '@noemata/specs/model/auth/auth.js';`,
          output: `import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Missing extension should resolve to .ts via @noemata/specs exports
        {
          code: `import type { AnyAuth } from '@noemata/specs/model/auth/auth';`,
          output: `import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Another @noemata/specs export group ("./api/*" -> "./src/shared/api/*")
        {
          code: `import { CurrentUserSpec } from '@noemata/specs/api/api.js';`,
          output: `import { CurrentUserSpec } from '@noemata/specs/api/api.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Handle wildcard exports with suffix like @noemata/std "./*.ts" -> "./src/shared/*.ts"
        {
          code: `import { fromExternalVariant } from '@noemata/std/variant.js';`,
          output: `import { fromExternalVariant } from '@noemata/std/variant.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Handle wildcard exports with suffix like "./server/*.ts" (extension correction)
        {
          code: `import { resolveRelative } from '@noemata/std/server/path.js';`,
          output: `import { resolveRelative } from '@noemata/std/server/path.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'incorrect_extension' }],
        },
        // Handle wildcard exports with suffix like "./server/*.ts" (missing extension)
        {
          code: `import { resolveRelative } from '@noemata/std/server/path';`,
          output: `import { resolveRelative } from '@noemata/std/server/path.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('reports imports whose files do not exist', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [],
      invalid: [
        // File that doesn't exist
        {
          code: `import foo from './nonexistent_file.js';`,
          filename: testFilePath,
          errors: [{ messageId: 'file_not_found' }],
        },
        {
          code: `import foo from './does_not_exist.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'file_not_found' }],
        },
        // Export from nonexistent file
        {
          code: `export { foo } from './nonexistent.js';`,
          filename: testFilePath,
          errors: [{ messageId: 'file_not_found' }],
        },
        // Export all from nonexistent file
        {
          code: `export * from './nonexistent.js';`,
          filename: testFilePath,
          errors: [{ messageId: 'file_not_found' }],
        },
        // Completely nonexistent extensionless import (can't be resolved)
        {
          code: `import foo from './totally_fake_module';`,
          filename: testFilePath,
          errors: [{ messageId: 'file_not_found' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('adds extensions to resolvable imports', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [],
      invalid: [
        // Missing .ts extension - should autofix
        {
          code: `import { importExtensionRule } from './import_extension';`,
          output: `import { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        {
          code: `import { filenameFormatRule } from './filename_format';`,
          output: `import { filenameFormatRule } from './filename_format.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Export from with missing extension - should autofix
        {
          code: `export { importExtensionRule } from './import_extension';`,
          output: `export { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Export all with missing extension - should autofix
        {
          code: `export * from './filename_format';`,
          output: `export * from './filename_format.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Type import with missing extension - should autofix
        {
          code: `import type { Rule } from './import_extension';`,
          output: `import type { Rule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Missing extension should resolve to .d.ts when that's the only match
        {
          code: `import type { TestTypesFixture } from './test_types';`,
          output: `import type { TestTypesFixture } from './test_types.d.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('preserves quote style when fixing imports', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [],
      invalid: [
        // Double quotes
        {
          code: `import { importExtensionRule } from "./import_extension";`,
          output: `import { importExtensionRule } from "./import_extension.ts";`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
        // Single quotes
        {
          code: `import { importExtensionRule } from './import_extension';`,
          output: `import { importExtensionRule } from './import_extension.ts';`,
          filename: testFilePath,
          errors: [{ messageId: 'missing_extension' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('ignores package imports', () => {
    ruleTester.run('import-extension', importExtensionRule, {
      valid: [
        { code: `import React from 'react';`, filename: testFilePath },
        { code: `import { useState } from 'react';`, filename: testFilePath },
        { code: `import path from 'node:path';`, filename: testFilePath },
        { code: `import fs from 'node:fs/promises';`, filename: testFilePath },
        { code: `import { foo } from '@scope/package';`, filename: testFilePath },
        { code: `import { bar } from '@scope/package/subpath';`, filename: testFilePath },
      ],
      invalid: [],
    });

    expect(true).toBe(true);
  });
});
