import { describe, expect, it } from 'vitest';
import { QueryMeasure } from './query_measure.ts';
import { q, QueryBinaryNode, QueryFunctionCallNode } from './query_node.ts';
import { mapNodes, type QueryNodeBase } from './query_node_base.ts';
import { InvocationWalkError } from './invocation_walk_error.ts';

/** Replaces identifier `a` with `b`. */
const renameA = (node: QueryNodeBase<string, unknown>): QueryNodeBase<string, unknown> =>
  node.kind === 'identifier' && node.body === 'a' ? q.uncached.ident('b') : node;

describe('mapChildren', () => {
  it('returns the node itself when no child changes', () => {
    const nodes = [
      q.uncached.binary(q.uncached.ident('x'), { and: {} }, q.uncached.ident('y')),
      q.uncached.call('f', [q.uncached.ident('x')]),
      q.uncached.case({ branches: [{ when: q.uncached.ident('x'), then: q.uncached.number(1) }] }),
      q.uncached.ident('a'),
    ];
    expect(nodes.filter((node) => node.mapChildren(renameA, undefined) !== node)).toEqual([]);
  });

  it('builds a node of the same class with the mapped children', () => {
    const binary = q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number(1));
    const call = q.uncached.call('f', [q.uncached.number(1), q.uncached.ident('a')]);
    const searched = q.uncached.case({
      branches: [{ when: q.uncached.ident('a'), then: q.uncached.number(1) }],
    });
    const mapped = [binary, call, searched].map((node) => node.mapChildren(renameA, undefined));
    expect({
      classes: [mapped[0] instanceof QueryBinaryNode, mapped[1] instanceof QueryFunctionCallNode],
      nodes: mapped,
      keys: mapped.map((node) => Object.keys(node.body as object)),
    }).toEqual({
      classes: [true, true],
      nodes: [
        q.uncached.binary(q.uncached.ident('b'), { equal: {} }, q.uncached.number(1)),
        q.uncached.call('f', [q.uncached.number(1), q.uncached.ident('b')]),
        q.uncached.case({
          branches: [{ when: q.uncached.ident('b'), then: q.uncached.number(1) }],
        }),
      ],
      keys: [['left', 'operator', 'right'], ['name', 'arguments'], ['branches']],
    });
  });

  it('refuses to walk an invocation without an environment', () => {
    const template = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('f', [value]));
    const bound = template.bind({ value: q.uncached.ident('x') });
    expect(() => bound.children()).toThrow(InvocationWalkError);
    expect(() => bound.mapChildren((node) => node, undefined)).toThrow(InvocationWalkError);
  });

  it('keeps a measure node whole', () => {
    class Rate extends QueryMeasure {
      markInterned(mark: { value(value: unknown): void }): void {
        mark.value(this.operands);
      }

      readonly definition = { rate: 'a' };
      get operands() {
        return [q.uncached.ident('a')];
      }
    }
    const measure = q.uncached.measure(new Rate());
    expect(measure.mapChildren(renameA, undefined)).toBe(measure);
  });
});

describe('mapNodes', () => {
  it('maps the nodes inside arrays and objects and keeps unchanged containers', () => {
    const unchanged = { items: [q.uncached.ident('x')], name: 'n' };
    const changed = { first: 'x', items: [q.uncached.number(1), q.uncached.ident('a')], last: 2 };
    const mapped = mapNodes(changed, renameA, undefined);
    expect({
      unchanged: mapNodes(unchanged, renameA, undefined) === unchanged,
      mapped,
      keys: Object.keys(mapped as object),
      original: changed.items[1],
      primitives: [mapNodes(1, renameA, undefined), mapNodes(null, renameA, undefined)],
    }).toEqual({
      unchanged: true,
      mapped: { first: 'x', items: [q.uncached.number(1), q.uncached.ident('b')], last: 2 },
      keys: ['first', 'items', 'last'],
      original: q.uncached.ident('a'),
      primitives: [1, null],
    });
  });
});
