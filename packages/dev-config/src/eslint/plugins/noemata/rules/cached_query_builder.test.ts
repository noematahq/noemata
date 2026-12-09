import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import { cachedQueryBuilderRule } from './cached_query_builder.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('cached-query-builder', () => {
  it('allows module constants and reports other reads', () => {
    ruleTester.run('cached-query-builder', cachedQueryBuilderRule, {
      valid: [
        { code: `const UTC = q.cached.string('UTC');` },
        { code: `export const ONE = q.cached.binary(q.cached.number(1), op, q.cached.number(1));` },
        { code: `function f() { return q.uncached.string('UTC'); }` },
        { code: `function f(cached) { return cached.ident('a'); }` },
        { code: `const ALL = q.cached.syntax.expression('ALL');` },
        { code: `const TABLE = lower(q.cached, 'events');` },
        { code: `const A = q['cached'].ident('a');` },
        { code: `const { cached } = q.table();` },
        { code: `const { uncached } = q;` },
      ],
      invalid: [
        {
          code: `function f(sql) { return q.cached.syntax.expression(sql); }`,
          errors: [{ messageId: 'cached' }],
        },
        {
          code: `function f(name) { return q.cached.placeholder(name, 'string'); }`,
          errors: [{ messageId: 'cached' }],
        },
        { code: `function f() { return lower(q.cached); }`, errors: [{ messageId: 'cached' }] },
        { code: `function f() { return q.cached.ident('a'); }`, errors: [{ messageId: 'cached' }] },
        { code: `let a = q.cached.ident('a');`, errors: [{ messageId: 'cached' }] },
        {
          code: `const make = () => q.cached.ident('a');`,
          errors: [{ messageId: 'cached' }],
        },
        {
          code: `class A { b = q.cached.ident('b'); }`,
          errors: [{ messageId: 'cached' }],
        },
        {
          code: `function f() { const a = q.cached.ident('a'); return a; }`,
          errors: [{ messageId: 'cached' }],
        },
        {
          code: `function f() { return q['cached'].ident('a'); }`,
          errors: [{ messageId: 'cached' }],
        },
        { code: `const C = q.cached;`, errors: [{ messageId: 'alias' }] },
        { code: `export const C = q['cached'];`, errors: [{ messageId: 'alias' }] },
        { code: `const { cached } = q;`, errors: [{ messageId: 'alias' }] },
        {
          code: `function f() { const { cached: build } = q; return build.ident('a'); }`,
          errors: [{ messageId: 'alias' }],
        },
      ],
    });
  });
});
