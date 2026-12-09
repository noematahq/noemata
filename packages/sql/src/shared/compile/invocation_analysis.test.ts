import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import { q, type QueryExpressionNode, type QueryNode } from '../query_node.ts';
import { QueryTemplate } from '../query_template.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { StructuralDialect } from './test_dialect.ts';
import { factsAndNames } from './expression_facts.ts';
import { levelReferences } from './references.ts';

const { context } = new StructuralDialect();

/** The level references and expression facts of `node`, with nodes expanded for comparison. */
function analysis(node: QueryNode) {
  const level = levelReferences(node, context);
  const { facts, names } = factsAndNames(node, context);
  return expandInvocations({
    level: level.entries,
    expression: { ...facts, references: [...(names ?? [])].sort() },
  });
}

function invocation(node: QueryNode): QueryInvocationNode {
  if (!QueryInvocationNode.is(node)) {
    throw new Error('Expected an invocation node');
  }
  return node;
}

describe('invocation analysis', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the prepared body through the arguments without building the bound tree', () => {
    const filtered = q.template(
      'statement',
      { columns: { list: 'select_item' }, where: { optional: 'expression' }, x: 'expression' },
      ({ columns, where, x }, tq) =>
        tq.select({
          items: [
            tq.selectItem(
              tq.aggregate(
                'count',
                { star: {} },
                { filter: tq.binary(x, { equal: {} }, tq.number(1)) },
              ),
            ),
            columns,
          ],
          from: tq.ident('t'),
          where,
        }),
    );
    const inner = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
    const outer = q.template('statement', { value: 'expression' }, ({ value }, tq) =>
      tq.select({ items: [tq.selectItem(inner.nest({ value }))], from: tq.ident('u') }),
    );
    const ident = (name: string) => q.uncached.ident(name) as QueryExpressionNode;
    const plainFiltered = q.uncached.select({
      items: [
        q.uncached.selectItem(
          q.uncached.aggregate(
            'count',
            { star: {} },
            { filter: q.uncached.binary(ident('b'), { equal: {} }, q.uncached.number(1)) },
          ),
        ),
        q.uncached.selectItem(ident('c')),
      ],
      from: q.uncached.ident('t'),
      where: ident('d'),
    });
    const plainOuter = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.call('abs', [ident('v')]))],
      from: q.uncached.ident('u'),
    });
    const invocations = [
      filtered.bind({
        columns: [q.uncached.selectItem(ident('c'))],
        where: ident('d'),
        x: ident('b'),
      }),
      outer.bind({ value: ident('v') }),
    ];
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const read = invocations.map(analysis);
    expect(bound.mock.calls.length).toBe(0);
    expect(read).toEqual([analysis(plainFiltered), analysis(plainOuter)]);
  });

  it('reads the level of every invocation of one prepared body by its arguments', () => {
    const template = q.template(
      'statement',
      { value: 'expression', where: { optional: 'expression' } },
      ({ value, where }, tq) =>
        tq.select({
          items: [tq.selectItem(tq.call('abs', [value])), tq.selectItem(tq.ident('kept'))],
          from: tq.ident('t'),
          where,
        }),
    );
    const ident = (name: string) => q.uncached.ident(name) as QueryExpressionNode;
    const first = template.bind({ value: ident('a'), where: ident('w') });
    const second = template.bind({ value: ident('b'), where: undefined });
    const { prepared } = invocation(first);
    const read = [first, second].map(analysis);
    expect({
      shared: invocation(second).prepared === prepared,
      read,
    }).toEqual({
      shared: true,
      read: [
        analysis(
          q.uncached.select({
            items: [
              q.uncached.selectItem(q.uncached.call('abs', [ident('a')])),
              q.uncached.selectItem(ident('kept')),
            ],
            from: q.uncached.ident('t'),
            where: ident('w'),
          }),
        ),
        analysis(
          q.uncached.select({
            items: [
              q.uncached.selectItem(q.uncached.call('abs', [ident('b')])),
              q.uncached.selectItem(ident('kept')),
            ],
            from: q.uncached.ident('t'),
          }),
        ),
      ],
    });
  });
});
