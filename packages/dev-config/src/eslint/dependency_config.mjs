import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'eslint/config';
/** @type {{development_sources: string[], shared_dev_dependencies: string[]}} */
const workspaceInputs = JSON.parse(
  readFileSync(new URL('../../../../workspace_inputs.json', import.meta.url), 'utf8'),
);

const basePath = fileURLToPath(new URL('../../../../', import.meta.url));
/** @type {import('eslint').Linter.Config} */
const development = {
  basePath,
  settings: {
    'import/core-modules': [
      ...workspaceInputs.shared_dev_dependencies,
      'vitest/config',
      'eslint/config',
      'eslint-config-prettier/flat',
    ],
  },
  rules: {
    'import/no-extraneous-dependencies': ['error', { devDependencies: true, includeTypes: true }],
    'import/order': [
      'error',
      {
        pathGroups: [
          { pattern: '@noemata/**', group: 'external', position: 'after' },
          ...workspaceInputs.shared_dev_dependencies.flatMap((pattern) => [
            { pattern, group: 'external' },
            { pattern: `${pattern}/**`, group: 'external' },
          ]),
        ],
        pathGroupsExcludedImportTypes: [],
      },
    ],
  },
};

export default defineConfig([
  {
    basePath,
    files: ['**/*.{mjs,mts,ts,js,jsx,tsx,cjs,cts}'],
    settings: { 'import/resolver': { typescript: { project: false } } },
    rules: {
      'import/no-extraneous-dependencies': [
        'error',
        { devDependencies: false, includeTypes: true },
      ],
    },
  },
  {
    ...development,
    files: ['**/*.{mjs,mts,ts,js,jsx,tsx,cjs,cts}'],
    ignores: ['**/src/**'],
  },
  {
    ...development,
    files: [
      '**/*.{test,test_d,stories}.*',
      '**/{testing,__mocks__,scripts,eslint,vitest}/**',
      '**/{testing,vitest,test_setup}*.ts',
      '**/{eslint,vitest}*.{mjs,mts,js,ts}',
      '**/*{_test_,_fixtures.}*',
      ...workspaceInputs.development_sources,
    ],
  },
]);
