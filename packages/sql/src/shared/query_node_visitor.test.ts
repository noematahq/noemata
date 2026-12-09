import { describe, expect, it } from 'vitest';
import { q, type QueryRelationNode } from './query_node.ts';
import { TestObjectNode } from './testing/test_object_node.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { NodeContext } from './node_context.ts';
import { TransparentVisitError } from './transparent_visit_error.ts';

const RELATION_KINDS: QueryNodeVisitor<string, string, QueryRelationNode> = {
  identifier: (node, prefix) => `${prefix}identifier ${String(node.body)}`,
  syntax: (node, prefix) => `${prefix}syntax ${node.body.syntax.position} ${node.text}`,
  select: (_node, prefix) => `${prefix}select`,
  values: (_node, prefix) => `${prefix}values`,
  set_operation: (_node, prefix) => `${prefix}set_operation`,
  aliased_relation: (node, prefix) => `${prefix}aliased ${node.body.alias.body}`,
  table_function: (node, prefix) => `${prefix}table_function ${node.body.name}`,
  join: (_node, prefix) => `${prefix}join`,
};

describe('QueryNodeBase.visit', () => {
  it("calls the handler of each node's kind with the node and the argument", () => {
    const relations: QueryRelationNode[] = [
      q.uncached.ident('events'),
      q.uncached.syntax.relation('numbers(10)'),
      q.uncached.tableFunction('numbers', [q.uncached.number(10)]),
      q.uncached.select({ items: [q.uncached.selectStar()] }),
      q.uncached.values([[q.uncached.number(1)]]),
      q.uncached.aliasedRelation(q.uncached.ident('events'), q.uncached.unqualifiedIdentifier('e')),
      q.uncached.join({ cross: { left: q.uncached.ident('a'), right: q.uncached.ident('b') } }),
    ];
    expect(relations.map((node) => node.visit(RELATION_KINDS, '> ', NodeContext.empty))).toEqual([
      '> identifier events',
      '> syntax relation numbers(10)',
      '> table_function numbers',
      '> select',
      '> values',
      '> aliased e',
      '> join',
    ]);
  });

  it('throws for an object node', () => {
    const box = new TestObjectNode('box', null);
    // @ts-expect-error An object node is outside the query grammar.
    expect(() => box.visit(RELATION_KINDS, '', NodeContext.empty)).toThrow(
      'An object node of kind "box" has no visitor handler.',
    );
  });

  it('throws TransparentVisitError for a slot that reaches no handler', () => {
    const slot = new QuerySlotNode({}, 0, 'select');
    // A visitor over a slot has no handler to write; only `unbound` is optional.
    expect(() => slot.visit({}, null, NodeContext.empty)).toThrow(TransparentVisitError);
    expect(slot.visit({ unbound: () => 'unbound' }, null, NodeContext.empty)).toBe('unbound');
  });
});
