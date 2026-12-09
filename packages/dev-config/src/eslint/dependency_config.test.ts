import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import eslintImport from 'eslint-plugin-import';
import tseslint from 'typescript-eslint';
import { afterEach, expect, it } from 'vitest';
import dependencyConfig from './dependency_config.mjs';

const rootDir = path.resolve(import.meta.dirname, '../../../..');
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('checks direct ownership while limiting shared tools and devDependencies to development files', async () => {
  const cacheDir = path.join(rootDir, '.nx');
  mkdirSync(cacheDir, { recursive: true });
  const directory = mkdtempSync(path.join(cacheDir, 'eslint-ownership-'));
  directories.push(directory);
  writeFileSync(
    path.join(directory, 'package.json'),
    JSON.stringify({ name: 'fixture', devDependencies: { typescript: '*' } }),
  );
  const lint = new ESLint({
    cwd: rootDir,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { import: eslintImport },
      },
      ...dependencyConfig,
    ],
  });
  const cases = {
    'src/shape.ts': "export type { UserConfig } from 'vitest';",
    'src/runtime.ts': "import 'vitest'; import 'typescript';",
    'src/runtime.test.ts':
      "import 'vitest'; import 'vitest/config'; import 'typescript'; import 'knip';",
    'src/eslint.config.ts': "import 'eslint';",
    'build.ts': "import 'typescript'; import 'knip';",
  };
  const results = await Promise.all(
    Object.entries(cases).map(async ([file, code]) => {
      const filename = path.join(directory, file);
      mkdirSync(path.dirname(filename), { recursive: true });
      writeFileSync(filename, code);
      const [result] = await lint.lintText(code, { filePath: filename });
      return [
        file,
        result!.messages
          .filter((message) => message.ruleId === 'import/no-extraneous-dependencies')
          .map((message) => message.message),
      ] as const;
    }),
  );
  expect(Object.fromEntries(results)).toEqual({
    'src/shape.ts': [
      "'vitest' should be listed in the project's dependencies. Run 'npm i -S vitest' to add it",
    ],
    'src/runtime.ts': [
      "'vitest' should be listed in the project's dependencies. Run 'npm i -S vitest' to add it",
      "'typescript' should be listed in the project's dependencies, not devDependencies.",
    ],
    'src/runtime.test.ts': [
      "'knip' should be listed in the project's dependencies. Run 'npm i -S knip' to add it",
    ],
    'src/eslint.config.ts': [],
    'build.ts': [
      "'knip' should be listed in the project's dependencies. Run 'npm i -S knip' to add it",
    ],
  });
});
