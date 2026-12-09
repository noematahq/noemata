import { describe, it, expect } from 'vitest';
import { RuleTester } from 'eslint';
import { filenameFormatRule } from './filename_format.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('filename-format', () => {
  it('should allow valid filenames in apps/ and packages/', () => {
    ruleTester.run('filename-format', filenameFormatRule, {
      valid: [
        // Valid filenames with lowercase, numbers, dots, underscores
        { code: `const x = 1;`, filename: '/project/packages/mylib/src/foo.ts' },
        { code: `const x = 1;`, filename: '/project/apps/web/src/bar.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/index.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/my_module.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/my_module.test.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/v1.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/api_v2.ts' },
        { code: `const x = 1;`, filename: '/project/packages/std/src/foo.d.ts' },
        { code: `const x = 1;`, filename: '/project/apps/ui/src/123.ts' },

        // Files outside apps/ and packages/ should be ignored
        { code: `const x = 1;`, filename: '/project/scripts/MyScript.ts' },
        { code: `const x = 1;`, filename: '/project/config/AppConfig.ts' },
        { code: `const x = 1;`, filename: '/some/other/path/CamelCase.ts' },
      ],
      invalid: [
        // Uppercase letters
        {
          code: `const x = 1;`,
          filename: '/project/packages/mylib/src/Foo.ts',
          errors: [{ messageId: 'invalid_filename' }],
        },
        {
          code: `const x = 1;`,
          filename: '/project/apps/web/src/MyComponent.tsx',
          errors: [{ messageId: 'invalid_filename' }],
        },

        // Hyphens (kebab-case)
        {
          code: `const x = 1;`,
          filename: '/project/packages/mylib/src/my-module.ts',
          errors: [{ messageId: 'invalid_filename' }],
        },
        {
          code: `const x = 1;`,
          filename: '/project/apps/web/src/use-hook.ts',
          errors: [{ messageId: 'invalid_filename' }],
        },

        // PascalCase
        {
          code: `const x = 1;`,
          filename: '/project/packages/ui/src/Button.tsx',
          errors: [{ messageId: 'invalid_filename' }],
        },

        // camelCase
        {
          code: `const x = 1;`,
          filename: '/project/packages/utils/src/myUtils.ts',
          errors: [{ messageId: 'invalid_filename' }],
        },

        // Mixed invalid characters
        {
          code: `const x = 1;`,
          filename: '/project/apps/web/src/My-Component_v2.tsx',
          errors: [{ messageId: 'invalid_filename' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('should handle Windows-style paths', () => {
    ruleTester.run('filename-format', filenameFormatRule, {
      valid: [
        // Windows paths with valid filenames
        {
          code: `const x = 1;`,
          filename: 'C:\\project\\packages\\mylib\\src\\foo.ts',
        },
        {
          code: `const x = 1;`,
          filename: 'C:\\project\\apps\\web\\src\\bar.ts',
        },
      ],
      invalid: [
        // Windows paths with invalid filenames
        {
          code: `const x = 1;`,
          filename: 'C:\\project\\packages\\mylib\\src\\Foo.ts',
          errors: [{ messageId: 'invalid_filename' }],
        },
        {
          code: `const x = 1;`,
          filename: 'C:\\project\\apps\\web\\src\\MyComponent.tsx',
          errors: [{ messageId: 'invalid_filename' }],
        },
      ],
    });

    expect(true).toBe(true);
  });

  it('should ignore files outside apps/ and packages/ directories', () => {
    ruleTester.run('filename-format', filenameFormatRule, {
      valid: [
        // These have uppercase but are outside target directories
        { code: `const x = 1;`, filename: '/project/README.md' },
        { code: `const x = 1;`, filename: '/project/scripts/Build.ts' },
        { code: `const x = 1;`, filename: '/project/tools/Generate-Types.ts' },
        { code: `const x = 1;`, filename: '/home/user/MyFile.ts' },
        { code: `const x = 1;`, filename: 'SomeFile.ts' },
      ],
      invalid: [],
    });

    expect(true).toBe(true);
  });
});
