import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { fixupConfigRules, includeIgnoreFile } from '@eslint/compat';
import { defineConfig } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import eslintImport from 'eslint-plugin-import';
import noemataPlugin from './plugins/noemata/noemata_plugin.ts';
import dependencyConfig from './dependency_config.mjs';
import { WHOLE_LIBRARY_IMPORTS } from './whole_library_imports.mjs';

const gitignorePath = fileURLToPath(new URL('../../../../.gitignore', import.meta.url));

const esm = ['**/*.{mjs,mts,ts,js,jsx,tsx}'];
const commonjs = ['**/*.{cjs,cts}'];
const all = [...esm, ...commonjs];

const config = defineConfig([
  includeIgnoreFile(gitignorePath),
  { ignores: ['**/*.snap'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  // eslint-plugin-import 2.32 calls APIs that ESLint 10 removed.
  fixupConfigRules(eslintImport.flatConfigs.recommended),
  {
    files: all,
    plugins: {
      '@noemata/eslint-plugin': noemataPlugin,
    },
    rules: {
      '@noemata/eslint-plugin/import-extension': 'error',
      'no-restricted-imports': ['error', { paths: WHOLE_LIBRARY_IMPORTS }],
      '@noemata/eslint-plugin/filename-format': 'error',
      '@noemata/eslint-plugin/no-relative-cross-package-imports': 'error',
      '@noemata/eslint-plugin/no-raw-nul-byte': 'error',
      '@noemata/eslint-plugin/no-error-field-redeclaration': 'error',
      '@noemata/eslint-plugin/cached-query-builder': 'error',
      '@noemata/eslint-plugin/no-object-literal-accessor': 'error',
      '@noemata/eslint-plugin/no-assigned-function-literal': 'error',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          fixStyle: 'separate-type-imports',
          prefer: 'type-imports',
        },
      ],
      'no-unused-vars': ['off'],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          vars: 'all',
          args: 'after-used',
          ignoreRestSiblings: false,
          varsIgnorePattern: '^_',
          argsIgnorePattern: '^_',
          caughtErrors: 'none',
        },
      ],
      '@typescript-eslint/parameter-properties': 'error',
      '@typescript-eslint/no-namespace': 'off',
      '@typescript-eslint/no-explicit-any': ['off'],
      '@typescript-eslint/no-empty-object-type': ['off'],
      'no-empty-pattern': 'off',
      'import/no-unresolved': 'off',
      'import/extensions': ['error', 'ignorePackages'],
      'import/order': [
        'error',
        {
          pathGroups: [
            {
              pattern: '@noemata/**',
              group: 'external',
              position: 'after',
            },
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
        },
      ],
      'no-console': 'error',
    },
  },
  {
    files: esm,
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals['shared-node-browser'],
      },
    },
  },
  {
    files: commonjs,
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        ...globals['shared-node-browser'],
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-var-requires': 'off',
    },
  },
  {
    // Compile and lowering code reads a query node's children before it tests their kinds.
    files: [
      'packages/sql/src/shared/compile/**/*.ts',
      'packages/sql/src/shared/plan/**/*.ts',
      'packages/clickhouse-sql/src/shared/**/*.ts',
      'packages/frames/src/shared/db/**/*.ts',
    ],
    ignores: ['**/*.test.ts'],
    rules: {
      '@noemata/eslint-plugin/raw-child-kind': 'error',
    },
  },
  {
    files: ['**/*.test.ts'],
    rules: {
      '@noemata/eslint-plugin/cached-query-builder': 'off',
    },
  },
  {
    // A test's objects die with the test process.
    files: ['**/*.test.{ts,tsx}'],
    rules: {
      '@noemata/eslint-plugin/no-object-literal-accessor': 'off',
      '@noemata/eslint-plugin/no-assigned-function-literal': 'off',
    },
  },
  {
    files: ['**/*.test_d.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  ...dependencyConfig,
  prettier,
]);

export default config;
