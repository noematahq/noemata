import { describe, expect, test } from 'vitest';
import { NodeRead } from '../node_read.ts';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { expressionSubqueryReads } from './subquery_references.ts';

describe('subquery references of invocations', () => {
  const absolute = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const template = q.template(
    'statement',
    {
      columns: { list: 'select_item' },
      where: { optional: 'expression' },
      value: 'expression',
      source: 'relation',
    },
    ({ columns, where, value, source }, tq) =>
      tq.select({
        items: [tq.selectItem(absolute.nest({ value })), columns],
        from: source,
        where,
      }),
  );
  const ident = (name: string | string[]) => q.uncached.ident(name);
  const inner = q.uncached.select({
    items: [q.uncached.selectItem(ident('depth'))],
    from: ident('other'),
  });
  const invocations = [
    template.bind({
      columns: [q.uncached.selectItem(ident(['s', 'Host']))],
      where: undefined,
      value: ident('Pod'),
      source: ident('spans'),
    }),
    template.bind({
      columns: [],
      where: q.uncached.in(ident('Name'), { subquery: inner }),
      value: q.uncached.scalarSubquery(inner),
      source: q.uncached.aliasedRelation(ident('logs'), q.uncached.unqualifiedIdentifier('l')),
    }),
  ];

  test('reads the subqueries of a body through the arguments', () => {
    const plain = invocations.map((invocation) =>
      expressionSubqueryReads(NodeRead.of(expandInvocations(invocation))).map(
        (query) => query.structuralKey,
      ),
    );
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) =>
        expressionSubqueryReads(NodeRead.of(invocation)).map((query) => query.structuralKey),
      ),
    );
    expect({ result, builds }).toEqual({ result: plain, builds: 0 });
    expect(plain.map((keys) => keys.length)).toEqual([0, 2]);
  });
});
