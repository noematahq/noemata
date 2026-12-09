import { fixupConfigRules } from '@eslint/compat';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import eslintReactPlugin from 'eslint-plugin-react';
import eslintReactHooksPlugin from 'eslint-plugin-react-hooks';
import eslintReactRefreshPlugin from 'eslint-plugin-react-refresh';
import base from './eslint.config.base.mjs';

export default defineConfig([
  base,
  {
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  // eslint-plugin-react 7.37 calls APIs that ESLint 10 removed.
  fixupConfigRules([
    eslintReactPlugin.configs.flat.recommended,
    eslintReactPlugin.configs.flat['jsx-runtime'],
  ]),
  eslintReactHooksPlugin.configs.flat['recommended-latest'],
  eslintReactRefreshPlugin.configs.recommended,
  {
    rules: {
      'react/prop-types': 'off',
      '@noemata/eslint-plugin/no-lucide-icon-literal-name': 'error',
      'no-restricted-syntax': [
        'error',
        {
          // A border adds its width to the height of an in-flow box, so the box is
          // no longer a multiple of the 4px unit. `outlineRule` / `edgeRule`
          // (`ui/rule.ts`) draw the same rule without taking room. A box with an
          // explicit height, an out-of-flow box and a spinner's stroke are exempt.
          selector: `JSXOpeningElement:not([name.name='Spinner']):not(:has(JSXAttribute[name.name=/^(h|height|boxSize|minH|minHeight|style)$/])):not(:has(JSXAttribute[name.name='position'][value.value='absolute'])) > JSXAttribute[name.name=/^(borderWidth|borderTopWidth|borderBottomWidth|borderBlockWidth|borderBlockStartWidth|borderBlockEndWidth|borderYWidth)$/]:matches([value.type='JSXExpressionContainer'], [value.value=/^[1-9]/])`,
          message:
            'A border adds its width to the height. Use `outlineRule` / `edgeRule` from `ui/rule.ts`.',
        },
        {
          selector: `JSXOpeningElement:not(:has(JSXAttribute[name.name=/^(h|height|boxSize|minH|minHeight|style)$/])):not(:has(JSXAttribute[name.name='position'][value.value='absolute'])) > JSXAttribute[name.name='border'][value.value=/^[1-9]/]`,
          message:
            'A border adds its width to the height. Use `outlineRule` / `edgeRule` from `ui/rule.ts`.',
        },
        {
          // `2xs` is 2px, which is not a multiple of the 4px row unit. It is fine
          // between items in a row, where it cannot change a height.
          selector: `JSXAttribute[name.name=/^(py|pt|pb|my|mt|mb|paddingY|paddingTop|paddingBottom|paddingBlock|paddingBlockStart|paddingBlockEnd|marginY|marginTop|marginBottom|marginBlock|marginBlockStart|marginBlockEnd|rowGap|insetBlock)$/][value.value='2xs']`,
          message: '`2xs` (2px) is horizontal spacing only. Use `xs` for a vertical space.',
        },
        {
          selector: `JSXOpeningElement[name.name=/^(VStack|Stack)$/] > JSXAttribute[name.name='gap'][value.value='2xs']`,
          message:
            '`2xs` (2px) is horizontal spacing only. Use `xs` for the gap of a vertical stack.',
        },
      ],
    },
  },
  {
    settings: {
      react: {
        version: '19.2',
      },
    },
  },
]);
