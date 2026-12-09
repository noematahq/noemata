import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, afterAll } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noRelativeCrossPackageImportsRule } from './no_relative_cross_package_imports.ts';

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

function createTempWorkspace(): {
  workspaceRoot: string;
  appContextFile: string;
  stdStringifyFile: string;
  stdIndexFile: string;
  appConfigContextFile: string;
} {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'noemata-nrcpi-'));

  // Mark this as a workspace root for the rule.
  writeFile(
    path.join(workspaceRoot, 'pnpm-workspace.yaml'),
    ['packages:', "  - 'apps/*'", "  - 'packages/*'", ''].join('\n'),
  );

  // App package
  writeFile(
    path.join(workspaceRoot, 'apps/app/package.json'),
    JSON.stringify({ name: '@noemata/app', type: 'module' }, null, 2),
  );

  const appContextFile = path.join(workspaceRoot, 'apps/app/src/context/init_context.ts');
  writeFile(appContextFile, `export const app = true;\n`);

  // std package (export mapping available)
  writeFile(
    path.join(workspaceRoot, 'packages/std/package.json'),
    JSON.stringify(
      {
        name: '@noemata/std',
        type: 'module',
        exports: {
          '.': './src/shared/index.ts',
          './stringify.ts': './src/shared/stringify.ts',
        },
      },
      null,
      2,
    ),
  );

  const stdStringifyFile = path.join(workspaceRoot, 'packages/std/src/shared/stringify.ts');
  writeFile(stdStringifyFile, `export function stringify(v: unknown) { return String(v); }\n`);

  const stdIndexFile = path.join(workspaceRoot, 'packages/std/src/shared/index.ts');
  writeFile(stdIndexFile, `export const assert = (v: unknown) => v;\n`);

  // app-config package (export mapping unavailable)
  writeFile(
    path.join(workspaceRoot, 'packages/app-config/package.json'),
    JSON.stringify({ name: '@noemata/app-config', type: 'module' }, null, 2),
  );

  const appConfigContextFile = path.join(
    workspaceRoot,
    'packages/app-config/src/shared/context.ts',
  );
  writeFile(appConfigContextFile, `export type AppTenantConfig = { id: string };\n`);

  return { workspaceRoot, appContextFile, stdStringifyFile, stdIndexFile, appConfigContextFile };
}

const { workspaceRoot, appContextFile, stdStringifyFile, stdIndexFile, appConfigContextFile } =
  createTempWorkspace();

afterAll(() => {
  try {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function toRelativeImport(fromFile: string, toFile: string): string {
  const relativePath = path.relative(path.dirname(fromFile), toFile);
  const normalized = relativePath.split(path.sep).join('/');
  return normalized.startsWith('.') ? normalized : `./${normalized}`;
}

describe('no-relative-cross-package-imports', () => {
  it('allows relative imports within the same package', () => {
    ruleTester.run('no-relative-cross-package-imports', noRelativeCrossPackageImportsRule, {
      valid: [
        {
          code: `import { stringify } from './stringify.ts';`,
          filename: stdIndexFile,
        },
      ],
      invalid: [],
    });

    expect(true).toBe(true);
  });

  it('ignores package imports', () => {
    ruleTester.run('no-relative-cross-package-imports', noRelativeCrossPackageImportsRule, {
      valid: [
        {
          code: `import { stringify } from '@noemata/std/stringify';`,
          filename: appContextFile,
        },
      ],
      invalid: [],
    });

    expect(true).toBe(true);
  });

  it('autofixes relative cross-package imports when exported', () => {
    const stringifyRelative = toRelativeImport(appContextFile, stdStringifyFile);
    const stdIndexRelative = toRelativeImport(appContextFile, stdIndexFile);

    ruleTester.run('no-relative-cross-package-imports', noRelativeCrossPackageImportsRule, {
      valid: [],
      invalid: [
        {
          code: `import { stringify } from '${stringifyRelative}';`,
          output: `import { stringify } from '@noemata/std/stringify.ts';`,
          filename: appContextFile,
          errors: [{ messageId: 'relative_cross_package_import' }],
        },
        {
          code: `import { assert } from '${stdIndexRelative}';`,
          output: `import { assert } from '@noemata/std';`,
          filename: appContextFile,
          errors: [{ messageId: 'relative_cross_package_import' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('reports when export mapping is unavailable', () => {
    const appConfigRelative = toRelativeImport(appContextFile, appConfigContextFile);

    ruleTester.run('no-relative-cross-package-imports', noRelativeCrossPackageImportsRule, {
      valid: [],
      invalid: [
        {
          code: `import { AppTenantConfig } from '${appConfigRelative}';`,
          filename: appContextFile,
          errors: [{ messageId: 'relative_cross_package_import_unfixable' }],
        },
      ],
    });

    expect(true).toBe(true);
  });
});
