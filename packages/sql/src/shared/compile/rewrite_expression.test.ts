import { describe, expect, it } from 'vitest';
import type { QueryExpressionNode } from '../query_node.ts';
import { q, QueryInNode } from '../query_node.ts';
import { disableNodeAccounting, enableNodeAccounting } from '../node_accounting.ts';
import { queryTemplate } from '../query_template.ts';
import { rewriteExpression, rewriteExpressionsIn } from './rewrite_expression.ts';

const upper = (node: QueryExpressionNode): QueryExpressionNode | undefined =>
  node.kind === 'identifier' && typeof node.body === 'string'
    ? q.uncached.ident(node.body.toUpperCase())
    : undefined;

describe('rewriteExpression', () => {
  it('visits parameter and raw nodes without rewriting their payloads', () => {
    const payload = [
      q.uncached.ident('a'),
      { template: 'welcome' },
      { template_slot: { index: 0 } },
    ];
    for (const node of [
      q.uncached.param('p', payload, 'json'),
      q.uncached.syntax.expression({ sql: '{p:JSON}', parameters: { p: payload } }),
    ]) {
      expect(rewriteExpression(node, upper)).toBe(node);
      expect(rewriteExpression(node, () => q.uncached.null())).toEqual(q.uncached.null());
    }
  });

  it('replaces an expression before its operands, in every position', () => {
    const node = q.uncached.call('f', [
      q.uncached.binary(
        q.uncached.ident('a'),
        { and: {} },
        q.uncached.call('g', [q.uncached.ident('b'), q.uncached.number(1)]),
      ),
    ]);
    const seen: string[] = [];
    const rewritten = rewriteExpression(node, (current) => {
      seen.push(current.kind);
      return current.kind === 'function_call' && current.body.name === 'g'
        ? q.uncached.ident('replaced')
        : upper(current);
    });
    expect({ rewritten, seen }).toEqual({
      rewritten: q.uncached.call('f', [
        q.uncached.binary(q.uncached.ident('A'), { and: {} }, q.uncached.ident('replaced')),
      ]),
      // The operands of `g` are not visited: the call is replaced whole.
      seen: ['function_call', 'binary', 'identifier', 'function_call'],
    });
  });

  it('preserves subtrees whose operands do not change', () => {
    const kept = q.uncached.call('g', [q.uncached.number(1), q.uncached.string('a')]);
    const node = q.uncached.binary(kept, { equal: {} }, q.uncached.ident('a'));
    const rewritten = rewriteExpression(node, upper);
    expect({
      kept: rewritten.kind === 'binary' && rewritten.body.left === kept,
      unchanged: rewriteExpression(kept, upper) === kept,
    }).toEqual({ kept: true, unchanged: true });
  });

  it('does not rewrite subqueries', () => {
    const subquery = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.ident('t'),
    });
    const node: QueryExpressionNode = new QueryInNode({
      expression: q.uncached.ident('a'),
      source: { subquery },
    });
    const rewritten = rewriteExpression(node, upper);
    expect(rewritten).toEqual(
      new QueryInNode({ expression: q.uncached.ident('A'), source: { subquery } }),
    );
  });

  it('replaces a native node by its rewritten wrapped node', () => {
    const inner = q.uncached.call('f', [q.uncached.ident('a')]);
    const node = q.uncached.native(inner, 'clickhouse');
    expect({
      changed: rewriteExpression(node, upper),
      unchanged: rewriteExpression(node, () => undefined) === node,
    }).toEqual({ changed: q.uncached.call('f', [q.uncached.ident('A')]), unchanged: true });
  });

  it('rewrites the expressions inside a value and keeps it when nothing changes', () => {
    const subquery = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.ident('t'),
    });
    const clauses = {
      items: [
        q.uncached.selectItem(q.uncached.ident('a')),
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('b')),
          q.uncached.unqualifiedIdentifier('b'),
        ),
      ],
      where: q.uncached.in(q.uncached.ident('c'), { subquery }),
    };
    const kept = { items: [q.uncached.selectItem(q.uncached.number(1))] };
    expect({
      rewritten: rewriteExpressionsIn(clauses, upper),
      unchanged: rewriteExpressionsIn(kept, upper) === kept,
    }).toEqual({
      rewritten: {
        items: [
          q.uncached.selectItem(q.uncached.ident('A')),
          q.uncached.aliasedSelectItem(
            q.uncached.selectItem(q.uncached.ident('B')),
            q.uncached.unqualifiedIdentifier('b'),
          ),
        ],
        where: new QueryInNode({ expression: q.uncached.ident('C'), source: { subquery } }),
      },
      unchanged: true,
    });
  });

  it('hands a read rewrite each node as read inside an invocation, and builds no node for a kept one', () => {
    const template = queryTemplate({ value: 'expression' }, ({ value }, tq) =>
      tq.binary(value, { and: {} }, tq.call('f', [value])),
    );
    const invocation = template.bind({ value: q.uncached.ident('a') });
    const seen: string[] = [];
    const accounting = enableNodeAccounting();
    let rewritten: QueryExpressionNode;
    try {
      rewritten = rewriteExpression(invocation, {
        read: (read) => {
          seen.push(`${read.kind} ${read.environment.isEmpty ? 'outside' : 'inside'}`);
          return undefined;
        },
      });
    } finally {
      disableNodeAccounting();
    }
    expect({
      kept: rewritten === invocation,
      built: accounting.report().summary.constructions,
      seen,
    }).toEqual({
      kept: true,
      built: 0,
      seen: ['binary inside', 'identifier outside', 'function_call inside', 'identifier outside'],
    });
  });
});
