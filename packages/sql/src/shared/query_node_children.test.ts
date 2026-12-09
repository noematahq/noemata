import { describe, expect, test } from 'vitest';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { AuthoredExpressionNode, q, QueryUnqualifiedIdentifierNode } from './query_node.ts';
import type { QueryExpressionNode, QueryNode } from './query_node.ts';
import type { QueryNodeBase } from './query_node_base.ts';
import { selectChildren } from './query_node_children.ts';
import { InvocationWalkError } from './invocation_walk_error.ts';

function identifiers(node: QueryNode): string[] {
  const found: string[] = [];
  const visit = (current: QueryNode): void => {
    if (current.kind === 'identifier') {
      const { body: identifier } = current;
      found.push(Array.isArray(identifier) ? identifier.join('.') : identifier);
    }
    for (const child of current.children()) {
      visit(child);
    }
  };
  visit(node);
  return found.sort();
}

describe('children', () => {
  test('reaches every expression position of a select, and never its bindings', () => {
    const node = q.uncached.select({
      with: {
        entries: [
          q.uncached.cte(
            q.uncached.unqualifiedIdentifier('c'),
            q.uncached.select({ items: [q.uncached.selectItem(q.uncached.ident('w'))] }),
          ),
        ],
      },
      items: [
        q.uncached.aliasedSelectItem(
          q.uncached.selectItem(q.uncached.ident('a')),
          q.uncached.unqualifiedIdentifier('alias'),
        ),
        q.uncached.selectItem(
          q.uncached.aggregate(
            'sum',
            { expressions: [q.uncached.ident('b')] },
            { filter: q.uncached.ident('f') },
          ),
        ),
        q.uncached.selectItem(
          q.uncached.over(
            q.uncached.ident('o'),
            q.uncached.windowSpecification({ partition_by: [q.uncached.ident('p')] }),
          ),
        ),
        q.uncached.selectStar(q.uncached.ident('t')),
      ],
      from: q.uncached.join({
        inner: {
          left: q.uncached.aliasedRelation(
            q.uncached.ident('t'),
            q.uncached.unqualifiedIdentifier('left'),
          ),
          right: q.uncached.ident('u'),
          condition: {
            on: q.uncached.binary(
              q.uncached.ident('t.id'),
              { equal: {} },
              q.uncached.ident('u.id'),
            ),
          },
        },
      }),
      where: q.uncached.in(q.uncached.ident('x'), {
        values: { expressions: [q.uncached.number(1)] },
      }),
      group_by: [q.uncached.ident('g')],
      having: q.uncached.isNull(q.uncached.ident('h')),
      order_by: [
        q.uncached.sort(
          q.uncached.case({
            branches: [{ when: q.uncached.ident('cw'), then: q.uncached.ident('ct') }],
          }),
        ),
      ],
      fetch: { count: q.uncached.param('n', 10, 'int32') },
    });
    expect(identifiers(node)).toEqual(
      ['a', 'b', 'ct', 'cw', 'f', 'g', 'h', 'o', 'p', 't', 't.id', 'u', 'u.id', 'w', 'x'].sort(),
    );
  });

  test('returns a list slot that stands in place of a list as one child', () => {
    const template = q.template(
      'statement',
      {
        items: { list: 'select_item' },
        args: { list: 'expression' },
        groups: { list: 'grouping_element' },
      },
      ({ items, args, groups }, tq) =>
        tq.select({ items, from: tq.ident('t'), where: tq.call('f', args), group_by: groups }),
    );
    const bound = template.bind({
      items: [q.uncached.selectStar()],
      args: [q.uncached.ident('x')],
      groups: [q.uncached.ident('g')],
    });
    if (!QueryInvocationNode.is(bound)) {
      throw new Error('Expected an invocation');
    }
    const body = bound.prepared;
    const children = body.children();
    expect({
      select: children.map((child) => child.kind),
      call: children[2]!.children().map((child) => child.kind),
      groupBy: children[3]!.children().map((child) => child.kind),
    }).toEqual({
      select: ['slot', 'identifier', 'function_call', 'group_by_clause'],
      call: ['slot'],
      groupBy: ['slot'],
    });
  });

  test('lists the children of a select without its FROM relation', () => {
    const select = q.uncached.select({
      items: [q.uncached.selectItem(q.uncached.ident('a'))],
      from: q.uncached.ident('t'),
      where: q.uncached.ident('w'),
    });
    if (select.kind !== 'select') {
      throw new Error('Expected SELECT');
    }
    expect(selectChildren(select.body, { from: false }).map((child) => child.kind)).toEqual([
      'select_item',
      'identifier',
    ]);
    expect(selectChildren(select.body, { from: true })).toEqual(select.children());
  });

  test('maps operands and keeps the aliases and names of bindings', () => {
    const a = () => q.uncached.unqualifiedIdentifier('a');
    const qualify = (node: QueryNodeBase<string, unknown>): QueryNodeBase<string, unknown> =>
      QueryUnqualifiedIdentifierNode.is(node) && node.body === 'a'
        ? q.uncached.ident(['t', 'a'])
        : node.mapChildren(qualify, undefined);
    const select = (column: QueryExpressionNode) =>
      q.uncached.select({
        with: {
          entries: [
            q.uncached.cse(a(), column),
            q.uncached.cte(a(), q.uncached.select({ items: [q.uncached.selectItem(column)] })),
          ],
        },
        items: [q.uncached.aliasedSelectItem(q.uncached.selectItem(column), a())],
        from: q.uncached.aliasedRelation(q.uncached.ident('t'), a()),
        named_windows: [
          q.uncached.namedWindow(a(), q.uncached.windowSpecification({ partition_by: [column] })),
        ],
      });
    expect(qualify(select(a()))).toEqual(select(q.uncached.ident(['t', 'a'])));
  });

  test('a leaf has no children', () => {
    expect(q.uncached.param('p', 1, 'int32').children()).toEqual([]);
    expect(q.uncached.number(1).children()).toEqual([]);
    expect(q.uncached.syntax.expression('x').children()).toEqual([]);
    expect(q.uncached.selectStar().children()).toEqual([]);
  });
});

/** A tree that holds a node of every class with children, in each of its child forms. */
function everyChildForm(): QueryNode {
  const x = (name: string): QueryExpressionNode => q.uncached.ident(name);
  const subquery = q.uncached.select({ items: [q.uncached.selectItem(x('s'))] });
  const windowSpec = q.uncached.windowSpecification({
    existing_window: q.uncached.windowReference(q.uncached.unqualifiedIdentifier('w')),
    partition_by: [x('wp')],
    order_by: [q.uncached.sort(x('wo'))],
    frame: {
      unit: { rows: {} },
      extent: {
        between: {
          start: { preceding: { offset: x('ws') } },
          end: { following: { offset: x('we') } },
        },
      },
    },
  });
  const expressions: QueryExpressionNode[] = [
    q.uncached.binary(x('l'), { add: {} }, x('r')),
    q.uncached.unary({ minus: {} }, x('u')),
    q.uncached.coalesce([x('c1'), x('c2')]),
    q.uncached.case({
      operand: x('co'),
      branches: [{ when: x('cw'), then: x('ct') }],
      else: x('ce'),
    }),
    q.uncached.cast(x('k'), 'int64'),
    q.uncached.subscript(x('m'), q.uncached.string('key')),
    q.uncached.row([x('r1'), x('r2')]),
    q.uncached.scalarSubquery(subquery),
    q.uncached.call('f', [x('a1'), x('a2')]),
    q.uncached.aggregate(
      'quantile',
      { expressions: [x('q')] },
      {
        parameters: [q.uncached.number(0.5)],
        filter: x('qf'),
        within_group: [q.uncached.sort(x('qw'))],
      },
    ),
    q.uncached.aggregate('count', { star: {} }),
    q.uncached.like(x('lk'), q.uncached.string('%'), { escape: q.uncached.string('!') }),
    q.uncached.like(x('lk2'), q.uncached.string('%')),
    q.uncached.in(x('i'), { values: { expressions: [x('i1'), x('i2')] } }),
    q.uncached.in(x('j'), { subquery }),
    q.uncached.between(x('b'), x('bl'), x('bu')),
    q.uncached.isNull(x('n')),
    q.uncached.over(x('o'), windowSpec),
    q.uncached.window({
      expression: x('rw'),
      partition_by: [x('rp')],
      order_by: [q.uncached.sort(x('ro'))],
    }),
    q.uncached.timeBucket(x('tb'), q.uncached.interval(1, 'hour'), q.uncached.string('UTC')),
    q.uncached.timerange(x('tr'), q.uncached.number(0), q.uncached.number(1)),
    q.uncached.timestamp(x('ts'), q.uncached.string('UTC')),
    q.uncached.timeInterval(q.uncached.number(60)),
    q.uncached.list([x('e1'), x('e2')]),
    q.uncached.listSlice(x('sl'), 2),
    q.uncached.native(x('nat'), 'clickhouse'),
    q.uncached.syntax.expression('a + b'),
    new AuthoredExpressionNode({ expression: x('au'), pointer: '/a' }),
  ];
  const select = q.uncached.select({
    with: {
      entries: [
        q.uncached.cte(q.uncached.unqualifiedIdentifier('c'), subquery),
        q.uncached.cse(q.uncached.unqualifiedIdentifier('k'), x('cse')),
      ],
    },
    items: [
      ...expressions.map((expression) => q.uncached.selectItem(expression)),
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(x('al')),
        q.uncached.unqualifiedIdentifier('a'),
      ),
      q.uncached.selectStar(),
    ],
    from: q.uncached.join({
      cross: {
        left: q.uncached.aliasedRelation(
          q.uncached.ident('t'),
          q.uncached.unqualifiedIdentifier('tt'),
        ),
        right: q.uncached.join({
          left: {
            left: q.uncached.ident('u1'),
            right: q.uncached.ident('u2'),
            condition: { using: { columns: ['id'] } },
          },
        }),
      },
    }),
    where: x('wh'),
    group_by: [
      q.uncached.groupingSets([
        [x('g1')],
        q.uncached.rollup([x('g2')]),
        q.uncached.cube([x('g3')]),
      ]),
    ],
    having: x('h'),
    named_windows: [q.uncached.namedWindow(q.uncached.unqualifiedIdentifier('w'), windowSpec)],
    order_by: [q.uncached.sort(x('ob'))],
    offset: q.uncached.param('o', 1, 'int32'),
    fetch: { count: q.uncached.param('f', 2, 'int32') },
  });
  return q.uncached.setOperation({
    left: select,
    operator: { union: {} },
    right: q.uncached.values([[x('v1'), x('v2')], [x('v3')]]),
    order_by: [q.uncached.sort(x('so'))],
    fetch: { count: q.uncached.param('sf', 3, 'int32') },
  });
}

/** The children `someChild` tests, in order, and the count it tests when the child at `stop` passes. */
function testedChildren(node: QueryNode, stop: number): { tested: QueryNode[]; passed: boolean } {
  const tested: QueryNode[] = [];
  const passed = node.someChild((child, list) => {
    list.push(child);
    return list.length === stop + 1;
  }, tested);
  return { tested, passed };
}

describe('someChild', () => {
  test('tests the nodes that children lists, in order, up to the first that passes', () => {
    const mismatches: string[] = [];
    let kinds = new Set<string>();
    const visit = (node: QueryNode): void => {
      kinds.add(node.kind);
      const children = node.children();
      const all = testedChildren(node, -1);
      const last = children.length - 1;
      const stopped = testedChildren(node, last);
      if (
        all.passed ||
        all.tested.length !== children.length ||
        all.tested.some((child, index) => child !== children[index]) ||
        stopped.passed !== children.length > 0 ||
        stopped.tested.length !== children.length
      ) {
        mismatches.push(node.kind);
      }
      if (children.length > 1) {
        const first = testedChildren(node, 0);
        if (!first.passed || first.tested.length !== 1) {
          mismatches.push(`${node.kind} (first)`);
        }
      }
      for (const child of children) {
        visit(child);
      }
    };
    visit(everyChildForm());
    kinds = new Set([...kinds].sort());
    expect({ mismatches, kinds: [...kinds] }).toEqual({
      mismatches: [],
      kinds: [
        'aggregate_call',
        'aliased_relation',
        'aliased_select_item',
        'authored',
        'between',
        'binary',
        'case',
        'cast',
        'coalesce',
        'cse',
        'cte',
        'cube',
        'expressions',
        'function_call',
        'group_by_clause',
        'grouping_sets',
        'identifier',
        'in',
        'interval_literal',
        'is_null',
        'join',
        'like',
        'literal',
        'macro',
        'named_window',
        'native',
        'over',
        'param',
        'rollup',
        'row',
        'scalar_subquery',
        'select',
        'select_item',
        'select_star',
        'set_operation',
        'sort',
        'subscript',
        'syntax',
        'unary',
        'values',
        'window',
        'window_reference',
        'window_specification',
      ],
    });
  });

  test('tests a list slot that stands in place of a list as one child', () => {
    const template = q.template(
      'statement',
      { items: { list: 'select_item' }, args: { list: 'expression' } },
      ({ items, args }, tq) => tq.select({ items, from: tq.ident('t'), where: tq.call('f', args) }),
    );
    const bound = template.bind({
      items: [q.uncached.selectStar()],
      args: [q.uncached.ident('x')],
    });
    if (!QueryInvocationNode.is(bound)) {
      throw new Error('Expected an invocation');
    }
    const select = testedChildren(bound.prepared, -1).tested;
    expect({
      select: select.map((child) => child.kind),
      call: testedChildren(select[2]!, -1).tested.map((child) => child.kind),
      invocation: () => testedChildren(bound, -1),
    }).toEqual({
      select: ['slot', 'identifier', 'function_call'],
      call: ['slot'],
      invocation: expect.any(Function),
    });
    // An invocation's children are read through its arguments, so a walk without an environment throws.
    expect(() => testedChildren(bound, -1)).toThrow(InvocationWalkError);
  });
});
