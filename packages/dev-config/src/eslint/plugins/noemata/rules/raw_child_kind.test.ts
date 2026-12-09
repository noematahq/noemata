import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import { rawChildKindRule } from './raw_child_kind.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('raw-child-kind', () => {
  it('reports the kind of a body field or a children element, and allows reads', () => {
    ruleTester.run('raw-child-kind', rawChildKindRule, {
      valid: [
        { code: `if (node.kind === 'binary') {}` },
        { code: `if (read.node.kind === 'binary') {}` },
        { code: `if (read.field('left').kind === 'identifier') {}` },
        { code: `if (node.body.kind === 'x') {}` },
        { code: `if (QueryNodeBase.readThrough(node.body.left).kind === 'identifier') {}` },
        { code: `const body = node.body; if (body.kind === 'x') {}` },
      ],
      invalid: [
        { code: `if (node.body.left.kind === 'identifier') {}`, errors: [{ messageId: 'raw' }] },
        {
          code: `switch (node.body.source.subquery.kind) {}`,
          errors: [{ messageId: 'raw' }],
        },
        { code: `if (node.children()[0].kind === 'literal') {}`, errors: [{ messageId: 'raw' }] },
        {
          code: `const { left } = node.body; if (left.kind === 'identifier') {}`,
          errors: [{ messageId: 'raw' }],
        },
        {
          code: `const left = node.body.left; if (left.kind === 'identifier') {}`,
          errors: [{ messageId: 'raw' }],
        },
        {
          code: `for (const item of node.body.items) { if (item.kind === 'select_star') {} }`,
          errors: [{ messageId: 'raw' }],
        },
      ],
    });
  });
});
