import { describe, expect, it } from 'vitest';
import { derivedDialect, structuralDialect } from './compile/test_dialect.ts';
import { NodeContext } from './node_context.ts';
import { NodeRead } from './node_read.ts';
import { q, type QueryNode, type QuerySyntaxNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryNodeVisitor } from './query_node_visitor.ts';

/** Test dialect that reads every text as the name it spells. */
const naming = derivedDialect(structuralDialect, {
  readSyntax: (syntax) => ({ node: q.uncached.ident(syntax.text) }),
  parseSyntax: (leaf: QuerySyntaxNode) => q.uncached.ident(leaf.text),
});

/** The kind each visitor handler receives. */
const kindOf = new Proxy({} as QueryNodeVisitor<string, null>, {
  get: () => (node: QueryNode) => node.kind,
});

describe('read-through nodes', () => {
  it('reads an authored node as its expression, and a parsed text leaf as its parse', () => {
    const leaf = q.uncached.syntax.expression('read_through_a');
    const authored = q.uncached.authored(leaf, '/a');
    expect({
      before: QueryNodeBase.readThrough(authored).kind,
      flags: [authored.readsThrough, leaf.readsThrough, q.uncached.ident('x').readsThrough],
    }).toEqual({ before: 'syntax', flags: [true, true, false] });
    leaf.parse(naming.context);
    expect({
      through: QueryNodeBase.readThrough(authored),
      read: NodeRead.of(authored).node,
      toText: QueryNodeBase.readThroughToText(authored),
      visited: authored.visit(kindOf, null, NodeContext.empty),
    }).toEqual({
      through: q.uncached.ident('read_through_a'),
      read: q.uncached.ident('read_through_a'),
      toText: leaf,
      visited: 'identifier',
    });
  });

  it('parses a tree with an authored text leaf in place and returns the same tree', () => {
    const authored = q.uncached.authored(q.uncached.syntax.expression('read_through_b'), '/b');
    const call = q.uncached.call('f', [authored]);
    const parsed = call.parse(naming.context);
    expect({ same: parsed === call, kept: call.body.arguments[0] === authored }).toEqual({
      same: true,
      kept: true,
    });
    expect(QueryNodeBase.readThrough(authored)).toEqual(q.uncached.ident('read_through_b'));
  });
});
