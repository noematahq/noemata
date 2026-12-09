import { describe, expect, it } from 'vitest';
import { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import { isParsedText, q, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import { clickhouseDialect } from './dialect.ts';

/**
 * Every node object of `value` in walk order: the nodes of each body, the
 * prepared body and the arguments of an invocation, and no text leaf's parse.
 */
function nodesOf(value: unknown, into: QueryNode[] = []): QueryNode[] {
  if (value instanceof QueryNodeBase) {
    const node = value as QueryNode;
    into.push(node);
    if (QueryInvocationNode.is(node)) {
      nodesOf(node.prepared, into);
      nodesOf(node.arguments, into);
    } else if (node.kind === 'syntax') {
      const { node: _parse, ...text } = node.body;
      nodesOf(text, into);
    } else {
      nodesOf(node.body, into);
    }
    return into;
  }
  if (Array.isArray(value)) {
    for (const element of value) {
      nodesOf(element, into);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      nodesOf(child, into);
    }
  }
  return into;
}

/** A select with text in every syntax position, an authored node, and an invocation with text and list arguments. */
function textTree(): QueryNode {
  const template = q.template(
    'statement',
    { items: { list: 'select_item' }, condition: 'expression' },
    ({ items, condition }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('service')), items],
        from: tq.ident('spans'),
        where: condition,
      }),
  );
  const invocation = template.bind({
    items: [q.uncached.syntax.selectItem('count() AS calls')],
    condition: q.uncached.syntax.expression('duration > 10'),
  });
  return q.uncached.select({
    with: {
      entries: [
        q.uncached.cte(
          q.uncached.unqualifiedIdentifier('recent'),
          q.uncached.syntax.statement('SELECT 1 AS one'),
        ),
      ],
    },
    items: [
      q.uncached.syntax.selectItem('a AS b'),
      q.uncached.selectItem(q.uncached.syntax.expression('a + 1')),
      q.uncached.selectItem(q.uncached.authored(q.uncached.syntax.expression('b * 2'), '/b')),
      q.uncached.selectItem(q.uncached.scalarSubquery(invocation)),
    ],
    from: q.uncached.join({
      cross: {
        left: q.uncached.syntax.relation('events'),
        right: q.uncached.aliasedRelation(
          q.uncached.syntax.name('db.users'),
          q.uncached.unqualifiedIdentifier('u'),
        ),
      },
    }),
    where: q.uncached.syntax.expression('x > 0'),
    group_by: q.uncached.groupBy([q.uncached.syntax.groupingElement('a')]),
    order_by: [q.uncached.syntax.sortItem('a DESC')],
  });
}

describe('QueryNodeBase.parse', () => {
  it('keeps every node of the tree in place and gives each text leaf its parse', () => {
    const tree = textTree();
    const before = nodesOf(tree);
    const parsed = tree.parseStatement(clickhouseDialect.context);
    const after = nodesOf(tree);
    const leaves = before.filter((node) => node.kind === 'syntax');
    expect({
      root: parsed === tree,
      count: after.length === before.length,
      same: after.every((node, index) => node === before[index]),
      leaves: leaves.length,
      parsed: leaves.filter(isParsedText).length,
    }).toEqual({ root: true, count: true, same: true, leaves: 11, parsed: 11 });
  });
});
