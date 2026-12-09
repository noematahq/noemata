import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import { noLucideIconLiteralNameRule } from './no_lucide_icon_literal_name.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

describe('no-lucide-icon-literal-name', () => {
  it('allows dynamic names and other components', () => {
    ruleTester.run('no-lucide-icon-literal-name', noLucideIconLiteralNameRule, {
      valid: [
        { code: `const a = <LucideIcon name={iconType} />;` },
        { code: `const a = <LucideIcon name={row.icon_type} size="sm" />;` },
        // Literal names remain allowed on other components.
        { code: `const a = <DataIcon name="funnel" />;` },
        { code: `const a = <LucideIcon {...props} />;` },
      ],
      invalid: [],
    });
  });

  it('flags a hardcoded name', () => {
    ruleTester.run('no-lucide-icon-literal-name', noLucideIconLiteralNameRule, {
      valid: [],
      invalid: [
        {
          code: `const a = <LucideIcon name="funnel" />;`,
          errors: [{ messageId: 'literal_name' }],
        },
        {
          code: `const a = <LucideIcon size="sm" name='chevron-up' />;`,
          errors: [{ messageId: 'literal_name' }],
        },
      ],
    });
  });
});
