import { defineConfig } from 'eslint/config';
import globals from 'globals';
import storybook from 'eslint-plugin-storybook';
import base from './eslint.config.base.mjs';
import { WHOLE_LIBRARY_IMPORTS } from './whole_library_imports.mjs';

/**
 * @type {any}
 */

const storybookConfig = storybook.configs['flat/recommended'];

export default defineConfig([
  base,
  {
    files: ['**/src/shared/blocks/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          // ESLint replaces the base rule's options. Include the base paths here too.
          paths: [
            ...WHOLE_LIBRARY_IMPORTS,
            {
              name: 'react',
              message:
                'src/shared/blocks is framework-agnostic. Use the local hooks (./use_memo.ts, ./use_effect.ts, etc.) instead of React hooks.',
            },
          ],
          patterns: ['react/*', 'react-dom', 'react-dom/*'],
        },
      ],
    },
  },
  {
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'import/enforce-node-protocol-usage': ['error', 'always'],
    },
  },
  storybookConfig,
]);
