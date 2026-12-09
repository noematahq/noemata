import { describe, expect, it } from 'vitest';
import { NodeRead } from '../node_read.ts';
import { QueryInvocationNode } from '../query_invocation_node.ts';
import { q, type QueryNode, type QueryRenderContext } from '../query_node.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { nestedLevelCount } from './levels.ts';

function invocation(node: QueryNode): QueryInvocationNode {
  if (!QueryInvocationNode.is(node)) {
    throw new Error('Expected an invocation node');
  }
  return node;
}

/** The nested level count of `node` read through its invocations. */
function count(node: QueryNode): number {
  const read = NodeRead.of(node);
  return nestedLevelCount(read.node, read.environment);
}

describe('level facts', () => {
  const level = (name: string, levelContext: QueryRenderContext | undefined) =>
    q.uncached.select({
      items: [q.uncached.selectStar()],
      from: q.uncached.ident(name),
      ...(levelContext === undefined ? {} : { context: levelContext }),
    });
  const template = q.template(
    'statement',
    {
      source: 'relation',
      window: 'context',
      arms: { list: 'select_item' },
    },
    ({ source, window, arms }, tq) =>
      tq.select({
        items: [arms],
        from: tq.join({
          cross: {
            left: source,
            right: tq.select({
              items: [tq.selectStar()],
              from: tq.ident('inner'),
              context: window,
            }),
          },
        }),
      }),
  );

  it('counts the nested levels of slots and context slots through the arguments', () => {
    const cases = {
      table: template.bind({
        source: q.uncached.ident('t'),
        window: {},
        arms: [q.uncached.selectItem(q.uncached.scalarSubquery(level('u', {})))],
      }),
      levels: template.bind({
        source: level('t', {}),
        window: {},
        arms: [
          q.uncached.selectItem(q.uncached.scalarSubquery(level('u', {}))),
          q.uncached.selectItem(q.uncached.scalarSubquery(level('v', undefined))),
        ],
      }),
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([key, node]) => [
          key,
          { read: count(node), bound: count(expandInvocations(node)) },
        ]),
      ),
    ).toEqual({
      table: { read: 2, bound: 2 },
      levels: { read: 3, bound: 3 },
    });
  });

  it('counts the levels of each invocation of one prepared body by its arguments', () => {
    const first = invocation(
      template.bind({ source: q.uncached.ident('t'), window: {}, arms: [] }),
    );
    const second = invocation(template.bind({ source: level('t', {}), window: {}, arms: [] }));
    expect([count(first), count(second)]).toEqual([1, 2]);
  });
});
