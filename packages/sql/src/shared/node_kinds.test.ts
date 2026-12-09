import { describe, expect, it } from 'vitest';
import { derivedDialect, structuralDialect } from './compile/test_dialect.ts';
import { NodeKinds } from './node_kinds.ts';
import { q, type QueryNode, type QuerySyntaxNode } from './query_node.ts';

/** The names of the groups in `node.kinds`, in declaration order. */
function groups(node: QueryNode): string[] {
  return Object.entries(NodeKinds)
    .filter(([, bit]) => (node.kinds & bit) !== 0)
    .map(([name]) => name);
}

/** Test dialect that reads every text as a call of `count` on the name it spells. */
const counting = derivedDialect(structuralDialect, {
  readSyntax: (syntax) => ({
    node: q.uncached.aggregate('count', { expressions: [q.uncached.ident(syntax.text)] }),
  }),
  parseSyntax: (leaf: QuerySyntaxNode) =>
    q.uncached.aggregate('count', { expressions: [q.uncached.ident(leaf.text)] }),
});

/** An equality whose right operand is a slot. */
const EQUALS = q.template('expression', { value: 'expression' }, ({ value }, tq) =>
  tq.binary(tq.ident('x'), { equal: {} }, value),
);

describe('node kinds', () => {
  it('unions the groups of a node and of the nodes below it', () => {
    const select = q.uncached.select({
      items: [
        q.uncached.selectItem(
          q.uncached.aggregate('count', { expressions: [q.uncached.ident('x')] }),
        ),
      ],
      from: q.uncached.ident(['db', 't']),
      where: q.uncached.binary(
        q.uncached.ident('y'),
        { equal: {} },
        q.uncached.param('p', 1, 'int64'),
      ),
    });
    expect(groups(select)).toEqual([
      'identifier',
      'qualifiedIdentifier',
      'param',
      'aggregate',
      'level',
    ]);
    expect(select.closed).toBe(false);
    expect(groups(q.uncached.select({ items: [], context: {} }))).toEqual([
      'level',
      'levelContext',
    ]);
  });

  it('gives an invocation the groups of its arguments and none of the slots its template declares', () => {
    const bound = EQUALS.bind({ value: q.uncached.placeholder('d', 'string') });
    expect(groups(bound)).toEqual(['identifier', 'placeholder', 'invocation']);
    expect(bound.holdsSlot).toBe(false);
    expect(bound.closed).toBe(false);
    expect(EQUALS.bind({ value: q.uncached.number(1) }).closed).toBe(true);
  });

  it('marks a text leaf with text only, before and after it parses', () => {
    const leaf = q.uncached.syntax.expression('kinds_text');
    const call = q.uncached.call('f', [leaf]);
    expect(groups(call)).toEqual(['text', 'functionCall']);
    const parse = leaf.parse(counting.context);
    expect(groups(parse)).toEqual(['identifier', 'aggregate']);
    expect(groups(leaf)).toEqual(['text']);
    expect(groups(call)).toEqual(['text', 'functionCall']);
  });
});
