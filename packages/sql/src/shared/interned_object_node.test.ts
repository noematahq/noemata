import { describe, expect, it } from 'vitest';
import type { InternedMark } from './interned_mark.ts';
import { InternedObjectNode, type InternedObjectParts } from './interned_object_node.ts';
import { q, type QueryExpressionNode, type QueryFunctionCallNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';

interface PairBody {
  readonly name: string;
  readonly value: QueryExpressionNode;
}

/** An interned object node that derives one call from its body. */
class PairNode extends InternedObjectNode<'test_pair', PairBody> {
  static override readonly internedKind = 'test_pair';
  readonly call: QueryFunctionCallNode;

  constructor(parts: InternedObjectParts<PairBody>) {
    super(PairNode.internedKind, parts);
    this.call = parts.build.call(parts.body.name, [parts.body.value]);
  }

  override markInterned(mark: InternedMark): void {
    mark.node(this.body.value);
    mark.node(this.call);
  }
}

describe('InternedObjectNode', () => {
  it('returns one node per body from the cached builders of a table', () => {
    const table = q.table();
    const build = table.cached;
    const pair = (name: string, value: QueryExpressionNode) =>
      build.object(PairNode, { name, value });
    const first = pair('abs', build.number(1));
    expect({
      same: pair('abs', build.number(1)) === first,
      otherName: pair('neg', build.number(1)) === first,
      otherValue: pair('abs', build.number(2)) === first,
      derived: first.call === build.call('abs', [build.number(1)]),
      stored: table.holds(first),
      level: QueryNodeBase.internedLevel(first),
      key:
        first.exactKey ===
        q.uncached.object(PairNode, { name: 'abs', value: q.uncached.number(1) }).exactKey,
    }).toEqual({
      same: true,
      otherName: false,
      otherValue: false,
      derived: true,
      stored: true,
      level: table.level,
      key: true,
    });
  });

  it('builds a new node for a body with an uncached node, and with the uncached builders', () => {
    const build = q.table().cached;
    const value = q.uncached.ident('interned_object_uncached');
    const cached = build.object(PairNode, { name: 'abs', value });
    const uncached = () =>
      q.uncached.object(PairNode, { name: 'abs', value: q.uncached.number(1) });
    expect({
      bypass: build.object(PairNode, { name: 'abs', value }) === cached,
      level: QueryNodeBase.internedLevel(cached),
      uncached: uncached() === uncached(),
    }).toEqual({ bypass: false, level: 0, uncached: false });
  });

  it('files the nodes of a class that declares its own kind', () => {
    expect({
      pair: InternedObjectNode.kindOf(PairNode),
      base: InternedObjectNode.kindOf(InternedObjectNode),
      other: InternedObjectNode.kindOf(Map),
    }).toEqual({ pair: 'test_pair', base: undefined, other: undefined });
  });
});
