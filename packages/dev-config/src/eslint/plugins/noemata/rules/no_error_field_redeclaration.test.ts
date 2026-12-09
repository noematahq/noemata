import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noErrorFieldRedeclarationRule } from './no_error_field_redeclaration.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('no-error-field-redeclaration', () => {
  it('allows fields that do not overwrite an Error member', () => {
    ruleTester.run('no-error-field-redeclaration', noErrorFieldRedeclarationRule, {
      valid: [
        { code: `class FooError extends Error { readonly code: string; }` },
        { code: `class FooError extends Error { declare readonly cause?: FooCause; }` },
        { code: `class FooError extends Error { name = 'FooError'; }` },
        { code: `class FooError extends Error { static name: string; }` },
        { code: `class FooError extends Error { ['cause']?: unknown; }` },
        { code: `abstract class FooError extends Error { abstract name: string; }` },
        // Not an error class, so `name` is an ordinary field.
        { code: `class DefinitionSchema extends SchemaBase { readonly name: string; }` },
        { code: `class FooError { cause?: unknown; }` },
      ],
      invalid: [],
    });
  });

  it('flags each Error member redeclared without an initializer', () => {
    ruleTester.run('no-error-field-redeclaration', noErrorFieldRedeclarationRule, {
      valid: [],
      invalid: [
        {
          code: `class FooError extends Error { readonly cause?: unknown; message: string; name: string; stack?: string; }`,
          errors: ['cause', 'message', 'name', 'stack'].map((name) => ({
            messageId: 'redeclared',
            data: { name },
          })),
        },
      ],
    });
  });

  it('recognizes an Error subclass by its superclass name or its own name', () => {
    ruleTester.run('no-error-field-redeclaration', noErrorFieldRedeclarationRule, {
      valid: [],
      invalid: [
        {
          code: `class NotFound extends ResponseError { cause?: unknown; }`,
          errors: [{ messageId: 'redeclared' }],
        },
        {
          code: `class NotFound extends errors.ResponseError { cause?: unknown; }`,
          errors: [{ messageId: 'redeclared' }],
        },
        {
          code: `class NotFoundError extends createErrorClass({ code: 'not_found' }) { cause?: unknown; }`,
          errors: [{ messageId: 'redeclared' }],
        },
        {
          code: `const NotFound = class extends Error { cause?: unknown; };`,
          errors: [{ messageId: 'redeclared' }],
        },
      ],
    });
  });
});
