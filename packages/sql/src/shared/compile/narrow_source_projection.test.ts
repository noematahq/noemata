import { expect, test } from 'vitest';
import { q } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { narrowSourceProjection } from './narrow_source_projection.ts';
import { structuralDialect } from './test_dialect.ts';

const source = q.uncached.select({
  items: [
    q.uncached.selectItem(q.uncached.ident('Value')),
    q.uncached.aliasedSelectItem(
      q.uncached.selectItem(q.uncached.ident('Time')),
      q.uncached.unqualifiedIdentifier('Time'),
    ),
  ],
  from: q.uncached.ident('readings'),
});

test('preserves explicit columns and source context', () => {
  const relation = q.uncached.select({ ...source.body, context: { timezone: 'UTC' } });
  expect(narrowSourceProjection(relation, ['Value'], structuralDialect)).toEqual(
    q.uncached.select({
      ...relation.body,
      items: [
        q.uncached.selectItem(q.uncached.ident('Value')),
        q.uncached.selectItem(q.uncached.ident('Time')),
      ],
    }),
  );
});

test('narrows a projection over a table function as over a table', () => {
  const relation = q.uncached.select({
    ...source.body,
    from: q.uncached.tableFunction('merge', [
      q.uncached.string('system'),
      q.uncached.string('^readings(_[0-9]+)?$'),
    ]),
  });
  expect(narrowSourceProjection(relation, ['Value'], structuralDialect)).toEqual(
    q.uncached.select({
      ...relation.body,
      items: [
        q.uncached.selectItem(q.uncached.ident('Value')),
        q.uncached.selectItem(q.uncached.ident('Time')),
      ],
    }),
  );
});

test('narrows beneath a scalar wrap unless a binding shadows a required name', () => {
  const projection = q.uncached.select({
    ...source.body,
    from: q.uncached.tableFunction('clusterAllReplicas', [
      q.uncached.ident('_cluster_name'),
      q.uncached.ident('readings'),
    ]),
  });
  // Wrap the projection in a scalar WITH scope, as a clustered level does.
  const wrap = (name: string) =>
    q.uncached.select({
      with: {
        entries: [
          q.uncached.cse(
            q.uncached.unqualifiedIdentifier(name),
            q.uncached.placeholder(name, 'string'),
          ),
        ],
      },
      items: [q.uncached.selectStar()],
      from: projection,
    });
  expect({
    narrowed: narrowSourceProjection(wrap('_cluster_name'), ['Value'], structuralDialect),
    shadowed: narrowSourceProjection(wrap('Value'), ['Value'], structuralDialect),
  }).toEqual({
    narrowed: q.uncached.select({
      ...wrap('_cluster_name').body,
      from: q.uncached.select({
        ...projection.body,
        items: [
          q.uncached.selectItem(q.uncached.ident('Value')),
          q.uncached.selectItem(q.uncached.ident('Time')),
        ],
      }),
    }),
    shadowed: undefined,
  });
});

test.each([
  q.uncached.select({ ...source.body, where: q.uncached.bool(true) }),
  q.uncached.select({ ...source.body, quantifier: { distinct: {} } }),
  q.uncached.select({ ...source.body, fetch: { count: 1 } }),
  q.uncached.select({ ...source.body, order_by: [q.uncached.sort(q.uncached.ident('Time'))] }),
  q.uncached.select({ ...source.body, items: [q.uncached.selectStar()] }),
  q.uncached.select({
    ...source.body,
    items: [q.uncached.selectItem(q.uncached.syntax.expression('unresolved'))],
  }),
  q.uncached.select({
    ...source.body,
    items: [
      q.uncached.aliasedSelectItem(
        q.uncached.selectItem(q.uncached.ident('Time')),
        q.uncached.unqualifiedIdentifier('Value'),
      ),
    ],
  }),
  q.uncached.select({
    ...source.body,
    items: [q.uncached.selectItem(q.uncached.call('random', []))],
  }),
  q.uncached.select({
    ...source.body,
    from: q.uncached.join({ cross: { left: q.uncached.ident('a'), right: q.uncached.ident('b') } }),
  }),
])('declines a source whose projection is not proven to preserve values: %j', (relation) => {
  expect(narrowSourceProjection(relation, ['Value'], structuralDialect)).toBeUndefined();
});

test('declines missing columns and an empty required projection', () => {
  expect({
    missing: narrowSourceProjection(source, ['Missing'], structuralDialect),
    empty: narrowSourceProjection(source, [], structuralDialect),
  }).toEqual({ missing: undefined, empty: undefined });
});

test('reads list, optional, and nested slots through the arguments', () => {
  const named = q.template('select_item', { value: 'expression' }, ({ value }, tq) =>
    tq.aliasedSelectItem(tq.selectItem(value), tq.unqualifiedIdentifier('Time')),
  );
  const template = q.template(
    'statement',
    { columns: { list: 'select_item' }, where: { optional: 'expression' }, value: 'expression' },
    ({ columns, where, value }, tq) =>
      tq.select({ items: [columns, named.nest({ value })], from: tq.ident('readings'), where }),
  );
  const invocations = [
    template.bind({
      columns: [q.uncached.selectItem(q.uncached.ident('Value'))],
      where: undefined,
      value: q.uncached.ident('Time'),
    }),
    template.bind({
      columns: [q.uncached.selectItem(q.uncached.ident('Value'))],
      where: q.uncached.bool(true),
      value: q.uncached.ident('Time'),
    }),
  ];
  const narrow = (relation: Parameters<typeof narrowSourceProjection>[0]) =>
    narrowSourceProjection(relation, ['Value'], structuralDialect);
  const plain = invocations.map((invocation) => narrow(expandInvocations(invocation)));
  const { result, builds } = countingBuilds(() => invocations.map(narrow));
  expect({ builds, refused: result.map((narrowed) => narrowed === undefined) }).toEqual({
    builds: 0,
    refused: [false, true],
  });
  expect(result.map((narrowed) => narrowed && expandInvocations(narrowed))).toEqual(plain);
});

test('narrows each arm of a UNION ALL whose arms select the same items', () => {
  const other = q.uncached.select({ ...source.body, from: q.uncached.ident('edges') });
  const union = (right: typeof source, quantifier: 'all' | 'distinct' = 'all') =>
    q.uncached.setOperation({
      left: source,
      operator: { union: {} },
      quantifier: quantifier === 'all' ? { all: {} } : { distinct: {} },
      right,
    });
  const narrowed = (arm: typeof source) =>
    q.uncached.select({
      ...arm.body,
      items: [
        q.uncached.selectItem(q.uncached.ident('Value')),
        q.uncached.selectItem(q.uncached.ident('Time')),
      ],
    });
  const swapped = q.uncached.select({ ...other.body, items: [...other.body.items].reverse() });
  expect({
    aligned: narrowSourceProjection(union(other), ['Value'], structuralDialect),
    swapped: narrowSourceProjection(union(swapped), ['Value'], structuralDialect),
    distinct: narrowSourceProjection(union(other, 'distinct'), ['Value'], structuralDialect),
  }).toEqual({
    aligned: q.uncached.setOperation({
      left: narrowed(source),
      operator: { union: {} },
      quantifier: { all: {} },
      right: narrowed(other),
    }),
    swapped: undefined,
    distinct: undefined,
  });
});
