import { afterEach, describe, expect, it, vi } from 'vitest';
import { q, type QueryNode } from './query_node.ts';
import { QueryTemplate } from './query_template.ts';
import { structuralTextIn } from './structural_key_in.ts';
import { NodeContext } from './node_context.ts';

describe('invocation keys', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The structural keys of each pair and whether keying them built a bound tree. */
  function keys(pairs: readonly (readonly [QueryNode, QueryNode])[]) {
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const equal = pairs.map(
      ([invocation, plain]) => invocation.structuralKey === plain.structuralKey,
    );
    return { equal, builtBoundTree: bound.mock.calls.length > 0 };
  }

  it('equals the structural key of the bound tree without building it', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [tq.call('plus', [value, tq.number(1)])]),
    );
    const sum = q.template({ left: 'expression', right: 'expression' }, ({ left, right }, tq) =>
      tq.call('plus', [absolute.nest({ value: left }), absolute.compose({ value: right })]),
    );
    const whole = q.template({ value: 'expression' }, ({ value }) => value);
    const plainAbsolute = (value: QueryNode) =>
      q.uncached.call('abs', [q.uncached.call('plus', [value as never, q.uncached.number(1)])]);
    const a = q.uncached.ident('a');
    const b = q.uncached.ident('b');
    expect(
      keys([
        [absolute.bind({ value: a }), plainAbsolute(a)],
        [
          sum.bind({ left: a, right: b }),
          q.uncached.call('plus', [plainAbsolute(a), plainAbsolute(b)]),
        ],
        [whole.bind({ value: a }), a],
        [
          q.uncached.call('minus', [absolute.bind({ value: a }), b]),
          q.uncached.call('minus', [plainAbsolute(a), b]),
        ],
      ]),
    ).toEqual({ equal: [true, true, true, true], builtBoundTree: false });
  });

  it('keys spliced lists and absent optional fields as the bound select', () => {
    const grouped = q.template(
      'statement',
      { where: { optional: 'expression' }, dimensions: { list: 'grouping_element' } },
      ({ where, dimensions }, tq) =>
        tq.select({
          items: [tq.selectItem(tq.ident('a'))],
          from: tq.ident('t'),
          where,
          group_by: [tq.ident('a'), dimensions],
        }),
    );
    const plain = (where?: QueryNode) =>
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.ident('t'),
        ...(where === undefined ? {} : { where: where as never }),
        group_by: [q.uncached.ident('a'), q.uncached.ident('b')],
      });
    const dimensions = [q.uncached.ident('b')];
    expect(
      keys([
        [grouped.bind({ where: undefined, dimensions }), plain()],
        [grouped.bind({ where: q.uncached.ident('c'), dimensions }), plain(q.uncached.ident('c'))],
      ]),
    ).toEqual({ equal: [true, true], builtBoundTree: false });
  });

  it('writes the structural text of the bound tree without building it', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const grouped = q.template(
      'statement',
      { where: { optional: 'expression' }, dimensions: { list: 'grouping_element' } },
      ({ where, dimensions }, tq) =>
        tq.select({
          items: [tq.selectItem(absolute.nest({ value: tq.ident('a') }))],
          from: tq.ident('t'),
          where,
          group_by: [tq.ident('a'), dimensions],
        }),
    );
    const a = q.uncached.ident('a');
    const b = q.uncached.ident('b');
    const pairs: (readonly [QueryNode, QueryNode])[] = [
      [absolute.bind({ value: a }), q.uncached.call('abs', [a])],
      [
        q.uncached.call('minus', [absolute.bind({ value: a }), b]),
        q.uncached.call('minus', [q.uncached.call('abs', [a]), b]),
      ],
      [
        grouped.bind({ where: undefined, dimensions: [b] }),
        q.uncached.select({
          items: [q.uncached.selectItem(q.uncached.call('abs', [a]))],
          from: q.uncached.ident('t'),
          group_by: [a, b],
        }),
      ],
    ];
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    const texts = pairs.map(([invocation]) => structuralTextIn(invocation, NodeContext.empty));
    expect({ built: bound.mock.calls.length, texts }).toEqual({
      built: 0,
      texts: pairs.map(([, plain]) => plain.structuralText()),
    });
  });

  it('reports a bound tree that a reader builds', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const invocation = absolute.bind({ value: q.uncached.ident('a') });
    const bound = vi.spyOn(QueryTemplate.prototype, 'boundBody');
    absolute.boundRoot([q.uncached.ident('a')]);
    expect({ built: bound.mock.calls.length, invocation: invocation.kind }).toEqual({
      built: 1,
      invocation: 'invocation',
    });
  });

  it('gives invocations with different arguments different keys', () => {
    const absolute = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    const a = absolute.bind({ value: q.uncached.ident('a') });
    const b = absolute.bind({ value: q.uncached.ident('b') });
    expect({
      structural: a.structuralKey === b.structuralKey,
      exact: a.exactKey === b.exactKey,
      again: a.exactKey === absolute.bind({ value: q.uncached.ident('a') }).exactKey,
    }).toEqual({ structural: false, exact: false, again: true });
  });
});
