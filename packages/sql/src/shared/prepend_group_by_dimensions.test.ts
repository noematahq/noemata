import { describe, expect, test } from 'vitest';
import type { DynamicStructuredSelect, StructuredQuery } from './structured_query.ts';
import { prependMissingGroupByDimensions } from './prepend_group_by_dimensions.ts';

/** Returns the SELECT items after prepending missing dimensions. */
function projectedSelect(query: DynamicStructuredSelect<undefined>) {
  const result = prependMissingGroupByDimensions(query);
  if (result.select === undefined) {
    return undefined;
  }
  return Array.isArray(result.select) ? result.select : [result.select];
}

/** Checks whether missing `group_by` dimensions are prepended to SELECT items. */
describe('prependMissingGroupByDimensions — projection recognition', () => {
  test('prepends a dimension that no select item projects', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { total: 'count()' } },
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', { as: { total: 'count()' } }]);
  });

  test('does not prepend a dimension already projected as a bare identifier', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: ['ServiceName', { as: { total: 'count()' } }],
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', { as: { total: 'count()' } }]);
  });

  test('does not prepend a dimension already projected via a record alias', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { ServiceName: 'lower(ServiceName)', total: 'count()' } },
        group_by: 'ServiceName',
      }),
    ).toEqual([{ as: { ServiceName: 'lower(ServiceName)', total: 'count()' } }]);
  });

  test('a qualified projection is a different expression from the bare dimension', () => {
    // The helper compares expression structure and does not resolve column names.
    expect(
      projectedSelect({
        from: 'spans',
        select: ['spans.ServiceName', { as: { total: 'count()' } }],
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', 'spans.ServiceName', { as: { total: 'count()' } }]);
  });

  test('a qualified dimension is prepended as authored', () => {
    expect(
      projectedSelect({
        from: 'metrics_sum',
        as: 'm',
        left_join: { from: 'metrics_gauge', as: 'g', on: 'm.Id = g.Id' },
        select: { as: { n: 'count()' } },
        group_by: 'm.MetricName',
      }),
    ).toEqual(['m.MetricName', { as: { n: 'count()' } }]);
  });

  test('qualified dimensions sharing a column name are each prepended', () => {
    // `a.name` and `b.name` are two dimensions of a self-join, not one.
    expect(
      projectedSelect({
        from: 'procs',
        as: 'a',
        left_join: { from: 'procs', as: 'b', on: 'a.pid = b.ppid' },
        select: { as: { n: 'count()' } },
        group_by: ['a.name', 'b.name'],
      }),
    ).toEqual(['a.name', 'b.name', { as: { n: 'count()' } }]);
  });

  test('an alias-map value projecting the dimension suppresses the prepend', () => {
    // The alias map already projects `parent.name`.
    expect(
      projectedSelect({
        from: 'procs',
        as: 'parent',
        left_join: { from: 'procs', as: 'child', on: 'parent.pid = child.ppid' },
        select: { as: { parent_name: 'parent.name', children: 'count(child.pid)' } },
        group_by: 'parent.name',
      }),
    ).toEqual([{ as: { parent_name: 'parent.name', children: 'count(child.pid)' } }]);
  });

  test('an unrelated alias sharing a column name does not cover the dimension', () => {
    expect(
      projectedSelect({
        from: 'logs',
        select: [{ as: { name: 'ServiceName' } }, { as: { total: 'count()' } }],
        group_by: 'k8s.name',
      }),
    ).toEqual(['k8s.name', { as: { name: 'ServiceName' } }, { as: { total: 'count()' } }]);
  });

  test('an `{ identifier }` dimension is prepended as itself', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { total: 'count()' } },
        group_by: { identifier: 'http.status_code' },
      }),
    ).toEqual([{ identifier: 'http.status_code' }, { as: { total: 'count()' } }]);
  });

  test('an `{ identifier }` projection suppresses the prepend', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: [{ identifier: 'http.status_code' }, { as: { total: 'count()' } }],
        group_by: { identifier: 'http.status_code' },
      }),
    ).toEqual([{ identifier: 'http.status_code' }, { as: { total: 'count()' } }]);
  });

  test('an `{ identifier }` dimension is not covered by same-spelled SQL text', () => {
    // `http.status_code` as text is `status_code` qualified by `http`; the
    // identifier is one column of that name. Different columns, both projected.
    expect(
      projectedSelect({
        from: 'spans',
        select: ['http.status_code'],
        group_by: { identifier: 'http.status_code' },
      }),
    ).toEqual([{ identifier: 'http.status_code' }, 'http.status_code']);
  });

  test('an alias covers an `{ identifier }` dimension of the same name', () => {
    // The alias projects a column called `http.status_code`; prepending the
    // dimension too would put two columns of that name in one result.
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { 'http.status_code': 'toString(Status)' } },
        group_by: { identifier: 'http.status_code' },
      }),
    ).toEqual([{ as: { 'http.status_code': 'toString(Status)' } }]);
  });

  test('two `{ identifier }` dimensions are each prepended', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { total: 'count()' } },
        group_by: [{ identifier: 'http.route' }, { identifier: 'http.method' }],
      }),
    ).toEqual([
      { identifier: 'http.route' },
      { identifier: 'http.method' },
      { as: { total: 'count()' } },
    ]);
  });

  test('prepends multiple missing dimensions in group_by order', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { total: 'count()' } },
        group_by: ['ServiceName', 'OperationName'],
      }),
    ).toEqual(['ServiceName', 'OperationName', { as: { total: 'count()' } }]);
  });

  test('prepends only the dimensions that are actually missing', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: ['ServiceName', { as: { total: 'count()' } }],
        group_by: ['ServiceName', 'OperationName'],
      }),
    ).toEqual(['OperationName', 'ServiceName', { as: { total: 'count()' } }]);
  });

  test('does not duplicate a repeated dimension', () => {
    expect(
      projectedSelect({ from: 'spans', select: ['ServiceName'], group_by: 'ServiceName' }),
    ).toEqual(['ServiceName']);
  });

  test('prepends the union of dimensions from a grouping_sets clause', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { n: 'count()' } },
        group_by: {
          grouping_sets: {
            by_service: ['ServiceName'],
            by_host: ['HostName'],
            total: [],
          },
        },
      }),
    ).toEqual(['ServiceName', 'HostName', { as: { n: 'count()' } }]);
  });

  test('a dimension shared by several sets is prepended once', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { n: 'count()' } },
        group_by: {
          grouping_sets: [['ServiceName', 'HostName'], ['ServiceName'], []],
        },
      }),
    ).toEqual(['ServiceName', 'HostName', { as: { n: 'count()' } }]);
  });
});

describe('prependMissingGroupByDimensions — structural opacity', () => {
  test('re-prepends a dimension projected only through a string `AS` alias', () => {
    // The structural pass cannot read the alias in SQL text. A record alias
    // (`{ ServiceName: 'svc' }`) is recognized as a projection.
    expect(
      projectedSelect({
        from: 'spans',
        select: ['svc AS ServiceName', { as: { total: 'count()' } }],
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', 'svc AS ServiceName', { as: { total: 'count()' } }]);
  });

  test('re-prepends a dimension projected only through a `{ sql }` fragment alias', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: [{ sql: 'svc AS ServiceName' }, { as: { total: 'count()' } }],
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', { sql: 'svc AS ServiceName' }, { as: { total: 'count()' } }]);
  });

  test('an unparseable string item does not blank out sibling bare identifiers', () => {
    // The invalid item stays opaque. The bare `ServiceName` item still
    // suppresses the prepend.
    expect(
      projectedSelect({
        from: 'spans',
        select: ['ServiceName', { sql: 'this is not valid SQL @#$' }],
        group_by: 'ServiceName',
      }),
    ).toEqual(['ServiceName', { sql: 'this is not valid SQL @#$' }]);
  });

  test('an `as` map may alias to `sql`, which no longer reads as a fragment', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: [{ as: { sql: 'X', total: 'count()' } }],
        group_by: 'total',
      }),
    ).toEqual([{ as: { sql: 'X', total: 'count()' } }]);
  });
});

describe('prependMissingGroupByDimensions — no-ops', () => {
  test('a `{ sql }` dimension is never prepended', () => {
    expect(
      projectedSelect({
        from: 'spans',
        select: { as: { total: 'count()' } },
        group_by: [{ sql: 'toStartOfHour(Timestamp)' }, 'ServiceName'],
      }),
    ).toEqual(['ServiceName', { as: { total: 'count()' } }]);
  });

  test('a `*` projection covers any dimension', () => {
    expect(projectedSelect({ from: 'spans', select: '*', group_by: 'ServiceName' })).toEqual(['*']);
  });

  test('returns the query unchanged when there is no group_by', () => {
    const query: StructuredQuery = { from: 'spans', select: { as: { total: 'count()' } } };
    expect(prependMissingGroupByDimensions(query)).toBe(query);
  });

  test('returns the query unchanged when there is no select', () => {
    const query: StructuredQuery = { from: 'spans', group_by: 'ServiceName' };
    expect(prependMissingGroupByDimensions(query)).toBe(query);
  });
});
