import { describe, expect, it, vi } from 'vitest';
import { groupByElements } from '@noemata/sql/group_by_elements.ts';
import { rewriteExpressionsIn } from '@noemata/sql/compile/rewrite_expression.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q, type QueryExpressionNode, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { forEachExpressionRead } from './expression_reads.ts';

/** The structural keys of the expressions `rewriteExpression` visits in `nodes`, skipping the operands where `skip` holds. */
function rewriteVisits(nodes: readonly QueryNode[], skip: (node: QueryExpressionNode) => boolean) {
  const keys: string[] = [];
  rewriteExpressionsIn(nodes, (node) => {
    keys.push(structuralKey(node));
    return skip(node) ? node : undefined;
  });
  return keys;
}

describe('forEachExpressionRead', () => {
  const inner = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const template = q.template(
    'statement',
    { args: { list: 'expression' }, value: 'expression', where: { optional: 'expression' } },
    ({ args, value, where }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.call('plus', [inner.nest({ value }), args]))],
        from: tq.ident('t'),
        where,
        group_by: [value],
      }),
  );
  const skipsCalls = (node: QueryExpressionNode) =>
    node.kind === 'function_call' && node.body.name === 'abs';

  it('visits the expressions of an invocation as rewriteExpression visits the bound tree, without building it', () => {
    const invocations = [undefined, q.uncached.ident('w')].map((where) =>
      template.bind({
        args: [q.uncached.ident('a'), q.uncached.number(1)],
        value: q.uncached.ident('x'),
        where,
      }),
    );
    const expanded = invocations.map((invocation) => {
      const select = expandInvocations(invocation);
      return select.kind === 'select'
        ? rewriteVisits(
            [
              ...select.body.items,
              select.body.where,
              ...(select.body.group_by?.elements ?? []),
            ].filter((node) => node !== undefined),
            skipsCalls,
          )
        : [];
    });
    const builds = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const visits = invocations.map((invocation) => {
      const keys: string[] = [];
      const select = NodeRead.of(invocation);
      if (!select.is('select')) {
        throw new Error('Expected a select');
      }
      const clauses = [
        ...select.list('items'),
        select.optional('where'),
        ...groupByElements(select),
      ];
      forEachExpressionRead(clauses, (read) => {
        keys.push(read.structuralKey);
        return read.is('function_call') && read.node.body.name === 'abs';
      });
      return keys;
    });
    expect({ visits, builds: builds.mock.calls.length }).toEqual({ visits: expanded, builds: 0 });
    builds.mockRestore();
    expect(visits.map((keys) => keys.length)).toEqual([5, 6]);
  });
});
