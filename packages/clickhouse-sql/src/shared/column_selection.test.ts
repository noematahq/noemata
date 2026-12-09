import { expect, test, vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { expandInvocations } from '@noemata/sql/testing/expand_invocations.ts';
import { narrowSourceProjection } from '@noemata/sql/compile/narrow_source_projection.ts';
import { columnSelection } from './column_selection.ts';
import { clickhouseDialect } from './dialect.ts';

test('narrows a source using a generic compatible selector and preserves explicit columns', () => {
  const source = q.uncached.select({
    items: [
      q.uncached.selectItem(q.uncached.syntax.expression('Time')),
      q.uncached.selectItem(q.uncached.syntax.expression("COLUMNS('^(counter_|gauge_)')")),
    ],
    from: q.uncached.ident('readings'),
  });
  const required = ['counter_cpu'];
  expect(narrowSourceProjection(source, required, clickhouseDialect)).toEqual(
    q.uncached.select({
      items: [
        q.uncached.selectItem(q.uncached.ident('Time')),
        q.uncached.selectItem(q.uncached.syntax.expression("COLUMNS('^(counter_cpu)$')")),
      ],
      from: q.uncached.ident('readings'),
    }),
  );
  expect(source.body.items).toHaveLength(2);
});

test.each([
  "COLUMNS('(?i)^counter_')",
  "COLUMNS('counter_.*')",
  "COLUMNS('^counter_') APPLY(toString)",
  "COLUMNS('^counter_') EXCEPT(counter_cpu)",
  "COLUMNS('^counter_') REPLACE(1 AS counter_cpu)",
  "t.COLUMNS('^counter_')",
  'COLUMNS(counter_cpu, missing)',
  "COLUMNS(x'56616C7565')",
  "COLUMNS(b'01010110')",
  "COLUMNS('",
  '*',
])('declines unresolved source selection %s', (sql) => {
  expect(
    clickhouseDialect.columnSelection(q.uncached.syntax.expression(sql), ['counter_cpu']),
  ).toBeUndefined();
});

test('retains selector enumeration for subcolumns and virtual columns', () => {
  expect(
    clickhouseDialect.columnSelection(q.uncached.syntax.expression("COLUMNS('T[.]x|_part')"), [
      'T.x',
      '_part',
    ]),
  ).toEqual({
    matches: ['T.x', '_part'],
    expression: q.uncached.syntax.expression("COLUMNS('^(T\\\\.x|_part)$')"),
  });
});

test('proves binding names excluded before narrowing a source', () => {
  const relation = q.uncached.select({
    items: [
      q.uncached.selectItem(q.uncached.ident('Time')),
      q.uncached.selectItem(q.uncached.syntax.expression("COLUMNS('^counter_')")),
    ],
    from: q.uncached.ident('readings'),
  });
  expect({
    excluded:
      narrowSourceProjection(relation, ['counter_cpu'], clickhouseDialect, ['Total']) !== undefined,
    explicit: narrowSourceProjection(relation, ['counter_cpu'], clickhouseDialect, ['Time']),
    possible: narrowSourceProjection(relation, ['counter_cpu'], clickhouseDialect, [
      'counter_total',
    ]),
  }).toEqual({ excluded: true, explicit: undefined, possible: undefined });
});

test('does not expose names excluded by the source or hide ambiguous projections', () => {
  const source = q.uncached.select({
    items: [q.uncached.selectItem(q.uncached.syntax.expression("COLUMNS('^counter_')"))],
    from: q.uncached.ident('readings'),
  });
  expect({
    excluded: narrowSourceProjection(source, ['gauge_cpu'], clickhouseDialect),
    unicode: narrowSourceProjection(source, ['counter_é'], clickhouseDialect),
    ambiguous: narrowSourceProjection(
      q.uncached.select({
        ...source.body,
        items: [...source.body.items, q.uncached.selectItem(q.uncached.ident('counter_cpu'))],
      }),
      ['counter_cpu'],
      clickhouseDialect,
    ),
  }).toEqual({ excluded: undefined, unicode: undefined, ambiguous: undefined });
});

test('considers every possible parent before excluding a subcolumn reference', () => {
  const source = q.uncached.select({
    items: [
      q.uncached.selectItem(q.uncached.ident('Time')),
      q.uncached.selectItem(q.uncached.ident('T')),
    ],
    from: q.uncached.ident('readings'),
  });
  expect({
    origins: clickhouseDialect.columnReferenceOrigins('T.x.y'),
    narrowed: narrowSourceProjection(source, ['Time'], clickhouseDialect, ['T.x.y']),
  }).toEqual({ origins: ['T', 'T.x', 'T.x.y'], narrowed: undefined });
});

test('selects the columns of a COLUMNS matcher that a nested invocation binds, without building the bound tree', () => {
  // A matcher syntax leaf holds no node, so the invocation's slots resolve to the matcher itself.
  const inner = q.template({ value: 'expression' }, ({ value }) => value);
  const outer = q.template({ matcher: 'expression' }, ({ matcher }) =>
    inner.nest({ value: matcher }),
  );
  const invocation = outer.bind({ matcher: q.uncached.syntax.expression("COLUMNS('^counter_')") });
  const names = ['Time', 'counter_cpu', 'counter_disk'];
  const expanded = columnSelection(expandInvocations(invocation), names);
  const builds = vi.spyOn(QueryTemplate.prototype, 'boundBody');
  const selection = columnSelection(invocation, names);
  expect({ selection, builds: builds.mock.calls.length }).toEqual({
    selection: expanded,
    builds: 0,
  });
  builds.mockRestore();
  expect(selection?.matches).toEqual(['counter_cpu', 'counter_disk']);
});
