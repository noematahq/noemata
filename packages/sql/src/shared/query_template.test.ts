import { describe, expect, it } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { invocationRoot } from './testing/invocation_root.ts';
import { QueryMeasure } from './query_measure.ts';
import {
  q,
  QueryFunctionCallNode,
  type QueryExpressionNode,
  type QueryNode,
  type QuerySelectNode,
} from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QueryTemplateError } from './query_template_error.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { acceptsTemplateValue, type TemplateInput } from './query_template_slot.ts';
import { rewriteExpression } from './compile/rewrite_expression.ts';
import { structuralKey } from './compile/with_entries.ts';
import { expandInvocations } from './testing/expand_invocations.ts';

function nodes(value: QueryExpressionNode): QueryNodeBase<string, unknown>[] {
  return [value, ...value.children().flatMap((child) => [child])];
}

describe('query templates', () => {
  it('shares fixed nodes and keeps interleaved bindings independent', () => {
    const fixed = q.uncached.string('fixed');
    const template = q.template({ source: 'identifier' }, ({ source }, tq) =>
      tq.call('concat', [source, fixed]),
    );
    const instance = template.prepare();
    const a = invocationRoot(instance.bind({ source: q.uncached.ident('a') }));
    const b = invocationRoot(instance.bind({ source: q.uncached.ident('b') }));
    expect([a, b]).toEqual([
      q.uncached.call('concat', [q.uncached.ident('a'), fixed]),
      q.uncached.call('concat', [q.uncached.ident('b'), fixed]),
    ]);
    if (a.kind !== 'function_call' || b.kind !== 'function_call') {
      throw new Error('Expected calls');
    }
    expect([
      a.body.arguments[1] === fixed,
      b.body.arguments[1] === fixed,
      a.body.arguments === b.body.arguments,
    ]).toEqual([true, true, false]);
    expect(nodes(a).every((node) => node instanceof QueryNodeBase)).toBe(true);
  });

  it('composes a child as an invocation of its template and forwards slots independently', () => {
    const child = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
    const parent = q.template({ left: 'literal', right: 'param' }, ({ left, right }, tq) =>
      tq.call('plus', [
        child.compose({ value: left }),
        child.compose({ value: right }),
        child.bind({ value: tq.number(-3) }),
      ]),
    );
    const values = { left: q.uncached.number(-1), right: q.uncached.param('n', -2, 'int64') };
    const result = invocationRoot(parent.bind(values));
    values.left = q.uncached.number(9);
    expect({
      nested:
        result.kind === 'function_call' &&
        result.body.arguments.every((argument) => QueryInvocationNode.is(argument)),
      expanded: expandInvocations(result),
    }).toEqual({
      nested: true,
      expanded: q.uncached.call('plus', [
        q.uncached.call('abs', [q.uncached.number(-1)]),
        q.uncached.call('abs', [q.uncached.param('n', -2, 'int64')]),
        q.uncached.call('abs', [q.uncached.number(-3)]),
      ]),
    });
    expect(JSON.stringify(result)).not.toContain('template');
  });

  it('owns distinct slot identities while sharing a definition', () => {
    const template = q.template({ value: 'number' }, ({ value }, tq) => tq.call('abs', [value]));
    const left = template.prepare();
    const right = template.prepare();
    expect(left.slots.value).not.toBe(right.slots.value);
    expect(left.slots.value.owner).not.toBe(right.slots.value.owner);
    expect([
      invocationRoot(left.bind({ value: q.uncached.number(1) })),
      invocationRoot(right.bind({ value: q.uncached.number(2) })),
      invocationRoot(left.bind({ value: q.uncached.number(3) })),
    ]).toEqual([
      q.uncached.call('abs', [q.uncached.number(1)]),
      q.uncached.call('abs', [q.uncached.number(2)]),
      q.uncached.call('abs', [q.uncached.number(3)]),
    ]);
  });

  it('rejects missing, extra and incompatible runtime arguments', () => {
    const template = q.template({ value: ['literal', 'param'] }, ({ value }) => value);
    for (const values of [
      {},
      { value: q.uncached.ident('a') },
      { value: q.uncached.number(1), extra: q.uncached.number(2) },
    ]) {
      expect(() => Reflect.apply(template.bind, template, [values])).toThrow(QueryTemplateError);
    }
    expect(invocationRoot(template.bind({ value: q.uncached.string('ok') }))).toEqual(
      q.uncached.string('ok'),
    );
    expect(() =>
      Reflect.apply(template.bind, template, [{ value: new QuerySlotNode({}, 0, 'literal') }]),
    ).toThrow(QueryTemplateError);
  });

  it('rejects slots captured from another instance', () => {
    let escaped: TemplateInput<QueryExpressionNode> = q.uncached.null();
    q.template({ value: 'identifier' }, ({ value }) => {
      escaped = value;
      return value;
    });
    expect(() => q.template({}, () => escaped)).toThrow('another instance');
    const child = q.template({ value: 'literal' }, ({ value }) => value);
    expect(() => Reflect.apply(child.compose, child, [{ value: escaped }])).toThrow(
      QueryTemplateError,
    );
  });

  it('rejects a measure that contains a slot', () => {
    class SlotMeasure extends QueryMeasure {
      markInterned(mark: { value(value: unknown): void }): void {
        mark.value(this.operands);
      }

      readonly definition = {};
      readonly operand: unknown;
      constructor(operand: unknown) {
        super();
        this.operand = operand;
      }
      get operands(): QueryExpressionNode[] {
        return [];
      }
    }
    expect(() =>
      q.template({ value: 'expression' }, ({ value }) =>
        q.uncached.measure(new SlotMeasure(value)),
      ),
    ).toThrow('A measure cannot contain template slots.');
  });

  it('binds a list body, sharing its fixed items, beside a slot named list', () => {
    const fixed = q.uncached.ident('fixed');
    const template = q.template(
      { list: 'expression' },
      { value: 'expression' },
      ({ value }, tq) => [tq.binary(q.uncached.ident('a'), { equal: {} }, value), fixed],
    );
    const named = q.template({ list: 'expression' }, ({ list }, tq) =>
      tq.binary(list, { equal: {} }, q.uncached.number(0)),
    );
    const bound = template.bind({ value: q.uncached.number(1) });
    expect({
      bound,
      fixed: bound[1] === fixed,
      named: invocationRoot(named.bind({ list: q.uncached.ident('x') })),
    }).toEqual({
      bound: [q.uncached.binary(q.uncached.ident('a'), { equal: {} }, q.uncached.number(1)), fixed],
      fixed: true,
      named: q.uncached.binary(q.uncached.ident('x'), { equal: {} }, q.uncached.number(0)),
    });
  });

  it('supports list slots in a list body and between fixed items', () => {
    const fixed = q.uncached.selectItem(q.uncached.ident('fixed'));
    const template = q.template(
      'statement',
      { before: { list: 'select_item' }, after: { list: 'select_item' } },
      ({ before, after }, tq) => tq.select({ items: [before, fixed, after] }),
    );
    for (const [before, after] of [
      [[], []],
      [[q.uncached.selectStar()], []],
      [[], [q.uncached.selectItem(q.uncached.number(1))]],
    ] as const) {
      const result = invocationRoot(template.bind({ before, after }));
      expect(result).toEqual(q.uncached.select({ items: [...before, fixed, ...after] }));
      if (result.kind !== 'select') {
        throw new Error('Expected SELECT');
      }
      expect(result.body.items[before.length]).toBe(fixed);
    }
  });

  it('composes list slots alongside fixed child arguments', () => {
    const child = q.template('statement', { columns: { list: 'select_item' } }, ({ columns }, tq) =>
      tq.select({ items: columns, from: tq.ident('events') }),
    );
    const fixed = q.uncached.selectItem(q.uncached.ident('fixed'));
    const parent = q.template('statement', { columns: { list: 'select_item' } }, ({ columns }) =>
      child.compose({ columns: [fixed, columns] }),
    );
    for (const columns of [[], [q.uncached.selectStar()]]) {
      expect(invocationRoot(parent.bind({ columns }))).toEqual(
        q.uncached.select({ items: [fixed, ...columns], from: q.uncached.ident('events') }),
      );
    }
  });

  it('does not visit or copy a fixed subquery while binding projections', () => {
    const fixed = q.uncached.select({
      items: Array.from({ length: 1000 }, (_, i) =>
        q.uncached.selectItem(
          q.uncached.call('plus', [q.uncached.ident(`c${i}`), q.uncached.number(i)]),
        ),
      ),
      from: q.uncached.ident('events'),
    });
    let reads = 0;
    const body = fixed.body;
    Object.defineProperty(fixed, 'body', {
      get() {
        reads++;
        return body;
      },
    });
    const template = q.template(
      'statement',
      { columns: { list: 'select_item' } },
      ({ columns }, tq) => tq.select({ items: columns, from: fixed }),
    );
    reads = 0;
    const first = invocationRoot(
      template.bind({ columns: [q.uncached.selectItem(q.uncached.ident('c0'))] }),
    );
    const second = invocationRoot(template.bind({ columns: [q.uncached.selectStar()] }));
    if (first.kind !== 'select' || second.kind !== 'select') {
      throw new Error('Expected SELECT');
    }
    expect({ reads, first: first.body.from === fixed, second: second.body.from === fixed }).toEqual(
      { reads: 0, first: true, second: true },
    );
  });

  it('copies only the paths to changing time bounds', () => {
    const items = [q.uncached.selectItem(q.uncached.ident('ServiceName'))];
    const relation = q.uncached.aliasedRelation(
      q.uncached.ident('events'),
      q.uncached.unqualifiedIdentifier('e'),
    );
    const timestamp = q.uncached.ident(['e', 'Timestamp']);
    const template = q.template(
      'statement',
      { start: 'number', end: 'number' },
      ({ start, end }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: tq.select({
            items,
            from: relation,
            where: tq.binary(
              tq.binary(timestamp, { greater_than_or_equal: {} }, start),
              { and: {} },
              tq.binary(timestamp, { less_than: {} }, end),
            ),
          }),
        }),
    );
    const first = invocationRoot(
      template.bind({ start: q.uncached.number(0), end: q.uncached.number(1000) }),
    );
    const second = invocationRoot(
      template.bind({ start: q.uncached.number(1000), end: q.uncached.number(2000) }),
    );
    if (
      first.kind !== 'select' ||
      second.kind !== 'select' ||
      first.body.from?.kind !== 'select' ||
      second.body.from?.kind !== 'select'
    ) {
      throw new Error('Expected nested SELECTs');
    }
    expect({
      outer: first === second,
      inner: first.body.from === second.body.from,
      items: first.body.from.body.items === items,
      relation: first.body.from.body.from === relation,
      secondItems: second.body.from.body.items === items,
    }).toEqual({ outer: false, inner: false, items: true, relation: true, secondItems: true });
  });

  it('shares supplied closed argument trees and treats parameter payloads as data', () => {
    const payload = { kind: 'template', body: new Date(0) };
    const parameter = q.uncached.param('p', payload, 'json');
    const argument = q.uncached.call('toString', [parameter]);
    const template = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('plus', [value, value]),
    );
    const result = invocationRoot(template.bind({ value: argument }));
    if (result.kind !== 'function_call') {
      throw new Error('Expected call');
    }
    expect(result.body.arguments.map((value) => value === argument)).toEqual([true, true]);
    expect(invocationRoot(template.bind({ value: parameter }))).toEqual(
      q.uncached.call('plus', [parameter, parameter]),
    );
  });

  it('rewrites bound trees normally while keeping untouched branches shared', () => {
    const fixed = q.uncached.number(7);
    const template = q.template({ value: 'identifier' }, ({ value }, tq) =>
      tq.call('plus', [value, fixed]),
    );
    const bound = template.bind({ value: q.uncached.ident('logical') });
    const rewritten = rewriteExpression(bound, (node) =>
      node.kind === 'identifier' ? q.uncached.ident('physical') : undefined,
    );
    expect(rewritten).toEqual(q.uncached.call('plus', [q.uncached.ident('physical'), fixed]));
    expect(rewriteExpression(bound, () => undefined)).toBe(bound);
    expect(structuralKey(bound)).toBe(
      structuralKey(q.uncached.call('plus', [q.uncached.ident('logical'), fixed])),
    );
    expect(QueryInvocationNode.is(rewritten)).toBe(false);
  });

  describe('invocation nodes', () => {
    const template = q.template({ value: 'identifier', bound: 'number' }, ({ value, bound }, tq) =>
      tq.call('least', [value, bound]),
    );

    it('holds the template, the prepared body, and the slot values', () => {
      const values = { value: q.uncached.ident('a'), bound: q.uncached.number(1) };
      const node = template.bind(values);
      values.value = q.uncached.ident('b');
      if (!QueryInvocationNode.is(node)) {
        throw new Error('Expected an invocation node');
      }
      expect({
        prepared: node.body === node.prepared && node.body instanceof QueryFunctionCallNode,
        template: node.template === template,
        arguments: node.arguments,
        keys: Object.keys(node),
        bound: invocationRoot(node),
      }).toEqual({
        prepared: true,
        template: true,
        arguments: [q.uncached.ident('a'), q.uncached.number(1)],
        keys: ['kind', 'body'],
        bound: q.uncached.call('least', [q.uncached.ident('a'), q.uncached.number(1)]),
      });
    });

    it('shares the prepared body across invocations', () => {
      const first = template.bind({ value: q.uncached.ident('a'), bound: q.uncached.number(1) });
      const second = template.bind({ value: q.uncached.ident('b'), bound: q.uncached.number(2) });
      if (!QueryInvocationNode.is(first) || !QueryInvocationNode.is(second)) {
        throw new Error('Expected invocation nodes');
      }
      const body = first.prepared;
      expect({
        shared: second.prepared === body,
        body: body.children().map((child) => [child.kind, child.body]),
        bound: [invocationRoot(first), invocationRoot(second)],
      }).toEqual({
        shared: true,
        body: [
          ['slot', { index: 0, types: 'identifier' }],
          ['slot', { index: 1, types: 'number' }],
        ],
        bound: [
          q.uncached.call('least', [q.uncached.ident('a'), q.uncached.number(1)]),
          q.uncached.call('least', [q.uncached.ident('b'), q.uncached.number(2)]),
        ],
      });
    });

    it('creates one invocation node per bind over the shared body', () => {
      const value = q.uncached.ident('a');
      const one = q.uncached.number(1);
      const first = template.bind({ value, bound: one });
      const again = template.prepare().bind({ bound: one, value });
      const body = (node: QueryExpressionNode) =>
        QueryInvocationNode.is(node) ? node.prepared : undefined;
      expect({
        same: again === first,
        body: body(again) !== undefined && body(again) === body(first),
        equal: again,
      }).toEqual({ same: false, body: true, equal: first });
    });

    it('wraps a slot result without copying it', () => {
      const passthrough = q.template({ value: 'expression' }, ({ value }) => value);
      const value = q.uncached.ident('a');
      const node = passthrough.bind({ value });
      expect({
        wrapped: QueryInvocationNode.is(node),
        root: invocationRoot(node) === value,
      }).toEqual({ wrapped: true, root: true });
    });
  });

  describe('level context slots', () => {
    const window = { timerange: { start: 0, end: 60_000 }, timezone: 'UTC' as const };
    const level = q.template(
      'statement',
      { source: 'relation', window: 'context' },
      ({ source, window }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: source,
          where: tq.bool(true),
          context: window,
        }),
    );

    it('binds the context of a level and keeps its fixed clauses shared', () => {
      const instance = level.prepare();
      const a = invocationRoot(instance.bind({ source: q.uncached.ident('logs'), window }));
      const b = invocationRoot(
        instance.bind({ source: q.uncached.ident('logs'), window: undefined }),
      );
      if (a.kind !== 'select' || b.kind !== 'select') {
        throw new Error('Expected selects');
      }
      expect({ a: a.body.context, b: 'context' in b.body }).toEqual({ a: window, b: false });
      expect(a.body.where === b.body.where).toBe(true);
    });

    it('substitutes a child whose body holds a level with a context into the parent body', () => {
      const parent = q.template('statement', { inner: 'context' }, ({ inner }, tq) =>
        tq.select({
          items: [tq.selectStar()],
          from: level.compose({ source: tq.ident('logs'), window: inner }),
        }),
      );
      const prepared = parent.prepared as QuerySelectNode;
      expect({
        substituted: !QueryInvocationNode.is(prepared.body.from),
        levels: parent.levels !== null,
      }).toEqual({ substituted: true, levels: true });
    });

    it('fills a nested level from a parent context slot', () => {
      const outer = q.template(
        'statement',
        { inner: 'context', outer: 'context' },
        ({ inner, outer }, tq) =>
          tq.select({
            items: [tq.selectStar()],
            from: level.compose({ source: tq.ident('logs'), window: inner }),
            context: outer,
          }),
      );
      const shifted = { ...window, transform: { shift: 'previous_period' as const } };
      const bound = invocationRoot(outer.bind({ inner: shifted, outer: window }));
      expect(bound).toEqual(
        q.uncached.select({
          items: [q.uncached.selectStar()],
          from: q.uncached.select({
            items: [q.uncached.selectStar()],
            from: q.uncached.ident('logs'),
            where: q.uncached.bool(true),
            context: shifted,
          }),
          context: window,
        }),
      );
    });

    it('rejects a context slot outside the context of a level', () => {
      expect(() =>
        q.template({ window: 'context' }, ({ window }, tq) =>
          tq.call('f', [window as unknown as QueryExpressionNode]),
        ),
      ).toThrow(QueryTemplateError);
      expect(() =>
        q.template('relation', { window: 'context' }, ({ window }, tq) =>
          tq.join({ left: tq.ident('a'), right: tq.ident('b'), context: window } as never),
        ),
      ).toThrow(QueryTemplateError);
    });

    it('rejects a syntax slot in the context of a level', () => {
      expect(() =>
        q.template('statement', { value: 'expression' }, ({ value }, tq) =>
          tq.select({ items: [tq.selectStar()], context: value as never }),
        ),
      ).toThrow(QueryTemplateError);
    });

    it('rejects syntax bound to a context slot', () => {
      expect(() =>
        level.bind({
          source: q.uncached.ident('logs'),
          window: q.uncached.ident('window') as never,
        }),
      ).toThrow(QueryTemplateError);
    });
  });
});

describe('identifier slots', () => {
  const projection = q.template(
    'select_item',
    { value: 'expression', alias: 'unqualified_identifier' },
    ({ value, alias }, tq) => tq.aliasedSelectItem(tq.selectItem(value), alias),
  );

  it('accepts each identifier class only where its kind or `identifier` is declared', () => {
    let unqualifiedSlot: QuerySlotNode | undefined;
    let identifierSlot: QuerySlotNode | undefined;
    q.template({ name: 'unqualified_identifier', any: 'identifier' }, ({ name, any }, tq) => {
      unqualifiedSlot = name;
      identifierSlot = any;
      return tq.call('f', [name, any]);
    });
    const name = q.uncached.ident('a');
    const path = q.uncached.ident(['db', 'a']);
    const accepts = (type: Parameters<typeof acceptsTemplateValue>[0], value: unknown) =>
      acceptsTemplateValue(type, value, true);
    expect({
      unqualified: [
        accepts('unqualified_identifier', name),
        accepts('unqualified_identifier', path),
      ],
      qualified: [accepts('qualified_identifier', name), accepts('qualified_identifier', path)],
      identifier: [accepts('identifier', name), accepts('identifier', path)],
      expression: [accepts('expression', name), accepts('relation', path)],
      other: [accepts('unqualified_identifier', q.uncached.string('a')), accepts('literal', name)],
      slots: [
        accepts('identifier', unqualifiedSlot),
        accepts('expression', unqualifiedSlot),
        accepts('unqualified_identifier', identifierSlot),
        accepts('qualified_identifier', unqualifiedSlot),
      ],
    }).toEqual({
      unqualified: [true, false],
      qualified: [false, true],
      identifier: [true, true],
      expression: [true, true],
      other: [false, false],
      slots: [true, true, false, false],
    });
  });

  it('admits a syntax leaf in the slots that its position fills', () => {
    const leaves = {
      expression: q.uncached.syntax.expression('a + 1'),
      relation: q.uncached.syntax.relation('db.t'),
      statement: q.uncached.syntax.statement('SELECT 1'),
      select_item: q.uncached.syntax.selectItem('a AS b'),
      sort_item: q.uncached.syntax.sortItem('a DESC'),
      grouping_element: q.uncached.syntax.groupingElement('ROLLUP(a)'),
      name: q.uncached.syntax.name('a'),
    };
    const kinds = [
      'expression',
      'relation',
      'select_item',
      'sort',
      'grouping_element',
      'syntax',
    ] as const;
    expect(
      Object.fromEntries(
        Object.entries(leaves).map(([position, leaf]) => [
          position,
          kinds.filter((kind) => acceptsTemplateValue(kind, leaf)),
        ]),
      ),
    ).toEqual({
      expression: ['expression', 'grouping_element', 'syntax'],
      relation: ['relation', 'syntax'],
      statement: ['relation', 'syntax'],
      select_item: ['select_item', 'syntax'],
      sort_item: ['sort', 'syntax'],
      grouping_element: ['grouping_element', 'syntax'],
      name: ['expression', 'relation', 'grouping_element', 'syntax'],
    });
  });

  it('binds a name in an alias position and rejects a path there', () => {
    expect(
      invocationRoot(
        projection.bind({
          value: q.uncached.ident('x'),
          alias: q.uncached.unqualifiedIdentifier('a'),
        }),
      ),
    ).toEqual(
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.ident('x')),
        q.uncached.unqualifiedIdentifier('a'),
      ),
    );
    expect(() =>
      projection.bind({
        value: q.uncached.ident('x'),
        alias: q.uncached.ident(['db', 'a']) as never,
      }),
    ).toThrow(QueryTemplateError);
  });

  it('admits only an unqualified identifier slot in an alias position', () => {
    q.template(
      'select_item',
      { value: 'expression', alias: 'identifier' },
      ({ value, alias }, tq) =>
        // @ts-expect-error An `identifier` slot can bind a qualified path.
        tq.aliasedSelectItem(tq.selectItem(value), alias),
    );
  });
});

describe('invocations', () => {
  const template = q.template(
    'statement',
    { columns: { list: 'select_item' }, source: 'relation' },
    ({ columns, source }, tq) => tq.select({ items: columns, from: source }),
  );

  it('returns a new invocation for each bind over the shared prepared body', () => {
    const values = {
      columns: [q.cached.selectItem(q.cached.ident('a'))],
      source: q.cached.ident('t'),
    };
    const first = template.bind(values);
    const again = template.bind(values);
    if (!QueryInvocationNode.is(first) || !QueryInvocationNode.is(again)) {
      throw new Error('Expected statement invocations');
    }
    expect({
      sameInvocation: again === first,
      samePrepared: again.prepared === first.prepared,
    }).toEqual({ sameInvocation: false, samePrepared: true });
  });
});

describe('relation templates', () => {
  it('accepts a table function as the body of a relation template', () => {
    const source = q.template('relation', { pattern: 'string' }, ({ pattern }, tq) =>
      tq.tableFunction('merge', [tq.string('system'), pattern]),
    );
    expect(invocationRoot(source.bind({ pattern: q.uncached.string('^part_log') }))).toEqual(
      q.uncached.tableFunction('merge', [
        q.uncached.string('system'),
        q.uncached.string('^part_log'),
      ]),
    );
  });
});

describe('optional and group by slots', () => {
  const grouped = q.template(
    'statement',
    {
      where: { optional: 'expression' },
      dimensions: { list: 'grouping_element' },
      offset: { optional: 'number' },
    },
    ({ where, dimensions, offset }, tq) =>
      tq.select({
        items: [tq.selectItem(tq.ident('a'))],
        from: tq.ident('t'),
        where,
        group_by: [tq.ident('a'), dimensions],
        offset,
      }),
  );

  it('leaves out a field whose optional slot is bound to undefined', () => {
    const bound = (where: QueryExpressionNode | undefined) =>
      invocationRoot(
        grouped.bind({
          where,
          dimensions: [],
          offset: undefined,
        }),
      );
    const absent = bound(undefined);
    expect({
      absent,
      present: bound(q.uncached.ident('b')),
      hasWhere: 'where' in absent.body,
    }).toEqual({
      absent: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.ident('t'),
        group_by: [q.uncached.ident('a')],
      }),
      present: q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.ident('t'),
        where: q.uncached.ident('b'),
        group_by: [q.uncached.ident('a')],
      }),
      hasWhere: false,
    });
  });

  it('splices a group by list argument into a fixed group by list', () => {
    const root = invocationRoot(
      grouped.bind({
        where: undefined,
        dimensions: [q.uncached.ident('b'), q.uncached.ident('c')],
        offset: q.uncached.number(5),
      }),
    );
    expect(root).toEqual(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        from: q.uncached.ident('t'),
        group_by: [q.uncached.ident('a'), q.uncached.ident('b'), q.uncached.ident('c')],
        offset: q.uncached.number(5),
      }),
    );
  });

  it('binds a whole group by list from a slot', () => {
    const template = q.template(
      'statement',
      { dimensions: { list: 'grouping_element' } },
      ({ dimensions }, tq) =>
        tq.select({ items: [tq.selectItem(tq.ident('a'))], group_by: dimensions }),
    );
    expect(invocationRoot(template.bind({ dimensions: [q.uncached.ident('a')] }))).toEqual(
      q.uncached.select({
        items: [q.uncached.selectItem(q.uncached.ident('a'))],
        group_by: [q.uncached.ident('a')],
      }),
    );
  });

  it('accepts a required slot for an optional one and rejects the reverse', () => {
    const optional = q.template(
      'statement',
      { value: { optional: 'expression' } },
      ({ value }, tq) => tq.select({ items: [tq.selectItem(tq.ident('a'))], where: value }),
    );
    const required = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('abs', [value]),
    );
    expect(() =>
      q.template('statement', { value: 'expression' }, ({ value }) => optional.compose({ value })),
    ).not.toThrow();
    expect(() =>
      q.template({ value: { optional: 'expression' } }, ({ value }) =>
        Reflect.apply(required.compose, required, [{ value }]),
      ),
    ).toThrow(QueryTemplateError);
  });

  it('rejects an optional slot in a list', () => {
    expect(() =>
      q.template({ value: { optional: 'expression' } }, ({ value }, tq) =>
        tq.call('abs', [value as unknown as QueryExpressionNode]),
      ),
    ).toThrow(QueryTemplateError);
  });
});

describe('nested invocations', () => {
  const inner = q.template({ value: 'expression' }, ({ value }, tq) => tq.call('abs', [value]));
  const outer = q.template({ left: 'expression', right: 'expression' }, ({ left, right }, tq) =>
    tq.call('plus', [inner.nest({ value: left }), inner.nest({ value: right })]),
  );

  it('keeps an invocation whose arguments are slots of the enclosing template', () => {
    const invocation = outer.bind({ left: q.uncached.ident('a'), right: q.uncached.number(1) });
    if (!QueryInvocationNode.is(invocation)) {
      throw new Error('Expected an invocation');
    }
    const prepared = invocation.prepared;
    if (prepared.kind !== 'function_call') {
      throw new Error('Expected a call');
    }
    const root = invocationRoot<QueryNode>(invocation);
    if (root.kind !== 'function_call') {
      throw new Error('Expected a call');
    }
    expect({
      root: root.body.arguments.map((arg) => invocationRoot(arg)),
      preparedHoldsInvocations: prepared.body.arguments.map((arg) => QueryInvocationNode.is(arg)),
      boundKeepsInvocations: root.body.arguments.map((arg) => QueryInvocationNode.is(arg)),
      sharedInner: root.body.arguments.map(
        (arg) => QueryInvocationNode.is(arg) && arg.template === inner,
      ),
      closed: invocation.closed,
      openPrepared: prepared.closed,
    }).toEqual({
      root: [
        q.uncached.call('abs', [q.uncached.ident('a')]),
        q.uncached.call('abs', [q.uncached.number(1)]),
      ],
      preparedHoldsInvocations: [true, true],
      boundKeepsInvocations: [true, true],
      sharedInner: [true, true],
      closed: true,
      openPrepared: false,
    });
  });

  it('rejects slots of the enclosing template in bind', () => {
    q.template({ value: 'expression' }, ({ value }) => {
      expect(() => Reflect.apply(inner.bind, inner, [{ value }])).toThrow(QueryTemplateError);
      return inner.nest({ value });
    });
  });
});
