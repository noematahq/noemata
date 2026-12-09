import { describe, expect, it } from 'vitest';
import { structuralDialect } from '@noemata/sql/compile/test_dialect.ts';
import { visitLevel, type NameNamespace } from '@noemata/sql/level_frames.ts';
import { NodeContext, type LevelPart } from '@noemata/sql/node_context.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { rewriteRead } from '@noemata/sql/template_rewrite.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import {
  q,
  type QueryIdentifierNode,
  type QueryNode,
  type QuerySelectNode,
} from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from './dialect.ts';

const ident = (name: string) => q.uncached.unqualifiedIdentifier(name);

/** `WITH 1 AS a, (SELECT 1) AS recent SELECT x AS a FROM events AS e JOIN users ON … WINDOW w AS ()`. */
function level(): QuerySelectNode {
  return q.uncached.select({
    with: {
      entries: [
        q.uncached.cse(ident('a'), q.uncached.number(1)),
        q.uncached.cte(
          ident('recent'),
          q.uncached.select({ items: [q.uncached.selectItem(q.uncached.number(1))] }),
        ),
      ],
    },
    items: [q.uncached.aliasedSelectItem(q.uncached.selectItem(q.uncached.ident('x')), ident('a'))],
    from: q.uncached.join({
      cross: {
        left: q.uncached.aliasedRelation(q.uncached.ident('events'), ident('e')),
        right: q.uncached.ident(['db', 'users']),
      },
    }),
    named_windows: [q.uncached.namedWindow(ident('w'), q.uncached.windowSpecification({}))],
  });
}

/** The kind of the node that binds `name` in `part` of the test level, or `null` when nothing does. */
function boundKind(
  name: string | string[],
  part: LevelPart = 'clauses',
  dialect: QueryDialect = clickhouseDialect,
  options: { nested?: boolean; namespace?: NameNamespace } = {},
): string | null {
  const frame = NodeContext.parsing(dialect).enterLevel(level(), part);
  const context =
    options.nested === true ? frame.enterLevel(q.uncached.select({ items: [] }), 'clauses') : frame;
  const found = context.lookup(q.uncached.ident(name), options.namespace);
  return found === undefined ? null : (found.value as QueryNode).kind;
}

describe('NodeContext.lookup', () => {
  it('answers an identifier from the level frames under the dialect rules', () => {
    expect({
      alias: boundKind('a'),
      standardAlias: boundKind('a', 'clauses', structuralDialect),
      nestedAlias: boundKind('a', 'clauses', clickhouseDialect, { nested: true }),
      qualifier: boundKind(['e', 'x']),
      table: boundKind(['users', 'x']),
      standardTable: boundKind(['users', 'x'], 'clauses', structuralDialect),
      path: boundKind(['db', 'users', 'x']),
      fromSources: boundKind(['e', 'x'], 'sources'),
      correlated: boundKind(['e', 'x'], 'clauses', clickhouseDialect, { nested: true }),
      cte: boundKind('recent', 'sources'),
      window: boundKind('w', 'clauses', clickhouseDialect, { namespace: 'window' }),
      column: boundKind('x'),
    }).toEqual({
      alias: 'aliased_select_item',
      standardAlias: 'cse',
      nestedAlias: 'cse',
      qualifier: 'aliased_relation',
      table: 'identifier',
      standardTable: null,
      path: 'identifier',
      fromSources: null,
      correlated: 'aliased_relation',
      cte: 'cte',
      window: 'named_window',
      column: null,
    });
  });

  it('lists the bindings a name shadows, innermost first', () => {
    const kinds = (dialect: QueryDialect, name: string) =>
      NodeContext.parsing(dialect)
        .enterLevel(level(), 'clauses')
        .lookupAll(q.uncached.ident(name))
        .map((found) => (found.value as QueryNode).kind);
    expect({
      clickhouse: kinds(clickhouseDialect, 'a'),
      standard: kinds(structuralDialect, 'a'),
      none: kinds(clickhouseDialect, 'x'),
    }).toEqual({ clickhouse: ['aliased_select_item', 'cse'], standard: ['cse'], none: [] });
  });

  it('answers a slot and a name a slot holds the same way', () => {
    const template = q.template('statement', { items: { list: 'select_item' } }, ({ items }, tq) =>
      tq.select({ items: [items], from: tq.ident('events') }),
    );
    const item = q.uncached.aliasedSelectItem(
      q.uncached.selectItem(q.uncached.ident('x')),
      ident('b'),
    );
    const invocation = template.bind({ items: [item] }) as QueryInvocationNode;
    const root = NodeContext.parsing(clickhouseDialect);
    const context = root.enter(invocation);
    const frame = context.enterLevel(invocation.prepared as QuerySelectNode, 'clauses');
    const name = frame.lookup(q.uncached.ident('b'));
    const slot = frame.lookup(template.slotNodes[0]!);
    // A slot's value is read outside the invocation, in the frames of the reader.
    const outside = (context: NodeContext | undefined) =>
      context !== undefined && context.isEmpty && context.frame === frame;
    expect({
      name: name?.value === item && outside(name.context) && name.frame === frame,
      slot: Array.isArray(slot?.value) && outside(slot.context) && slot.frame === null,
      unbound: root.lookup(template.slotNodes[0]!) === undefined,
    }).toEqual({ name: true, slot: true, unbound: true });
  });

  it("answers a name in a slot's value from the frames of the level the value is placed in", () => {
    const template = q.template('statement', { condition: 'expression' }, ({ condition }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('x'))],
        from: tq.aliasedRelation(tq.ident('events'), tq.unqualifiedIdentifier('e')),
        where: condition,
      }),
    );
    const invocation = template.bind({
      condition: q.uncached.ident(['e', 'x']),
    }) as QueryInvocationNode;
    const select = invocation.prepared as QuerySelectNode;
    const frame = NodeContext.parsing(clickhouseDialect)
      .enter(invocation)
      .enterLevel(select, 'clauses');
    const kind = (node: QueryNode, context: NodeContext) =>
      node.kind === 'identifier'
        ? ((context.lookup(node)?.value as QueryNode | undefined)?.kind ?? null)
        : null;
    // The `WHERE` slot reads as the identifier it is bound to.
    const visited = (select.body.where as QueryIdentifierNode).visit(
      { identifier: (node, _arg, context) => kind(node, context) },
      null,
      frame,
    );
    const where = NodeRead.of(select, frame).field('where');
    const rewritten: (string | null)[] = [];
    rewriteRead(select.body.where!, frame, (node, context) => {
      rewritten.push(kind(node, context));
      return node;
    });
    expect({
      visit: visited,
      read: kind(where.node, where.environment),
      rewriteRead: rewritten,
    }).toEqual({
      visit: 'aliased_relation',
      read: 'aliased_relation',
      rewriteRead: ['aliased_relation'],
    });
  });
});

describe('visitLevel', () => {
  it('visits WITH entries, then FROM, then the clauses, each in its frame', () => {
    const order: string[] = [];
    const select = level();
    visitLevel(
      select,
      {
        withEntry: (entry, _arg, context) => order.push(`with ${entry.kind} ${context.part}`),
        sources: (relation, _arg, context) => order.push(`from ${relation.kind} ${context.part}`),
        clause: (clause, _value, _arg, context) => order.push(`${clause} ${context.part}`),
        arm: (_arm, side) => order.push(side),
      },
      null,
      NodeContext.empty,
    );
    expect(order).toEqual([
      'with cse sources',
      'with cte sources',
      'from join sources',
      'items clauses',
      'named_windows clauses',
    ]);
  });
});
