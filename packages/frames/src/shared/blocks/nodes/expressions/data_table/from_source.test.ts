import { describe, expect, test } from 'vitest';
import { classifyFrom, fromForQuerySlot } from './from_source.ts';

describe('classifyFrom', () => {
  test('a bare string is a table reference', () => {
    expect(classifyFrom('spans')).toEqual({ kind: 'reference', name: 'spans' });
  });

  test('a { sql } object is a query fragment', () => {
    const query = { sql: 'SELECT 1' };
    expect(classifyFrom(query)).toEqual({ kind: 'query', query });
  });

  test.each([
    ['query', { query: { from: 'spans' } }],
    ['unbound_query', { unbound_query: 'SELECT 1' }],
    ['range_query', { range_query: { from: 'spans' } }],
    ['timeseries_query', { timeseries_query: { from: 'spans' } }],
  ])('a %s tag is a tagged query (composed as a sub-query)', (_tag, query) => {
    expect(classifyFrom(query)).toEqual({ kind: 'tagged_query', query });
  });

  test('an @expr/ query expression is an expression (evaluated to a Table)', () => {
    const expression = { '@expr/query': { from: 'spans' } };
    expect(classifyFrom(expression)).toEqual({ kind: 'expression', expression });
  });

  test('a non-query @expr/ expression is an expression', () => {
    const expression = { '@expr/get_context': 'events' };
    expect(classifyFrom(expression)).toEqual({ kind: 'expression', expression });
  });

  test('raw rows are data', () => {
    const value = [{ id: 1 }];
    expect(classifyFrom(value)).toEqual({ kind: 'data', value });
  });
});

describe('fromForQuerySlot', () => {
  const isViewTable = (name: string) => name === 'otel_logs';

  test('makes a view-table reference a tagged sub-query so the unbound wrapper re-applies ambient context', () => {
    expect(fromForQuerySlot('otel_logs', { isViewTable })).toEqual({
      query: { from: 'otel_logs' },
    });
  });

  test('leaves a non-view reference (CTE / context-bound table) bare', () => {
    expect(fromForQuerySlot('some_cte', { isViewTable })).toBe('some_cte');
  });

  test('leaves a reference bare when no isViewTable is provided', () => {
    expect(fromForQuerySlot('otel_logs')).toBe('otel_logs');
  });

  test('wraps a `{ sql }` query in an `unbound_query` level', () => {
    const query = { sql: 'SELECT {n:UInt8} AS n', parameters: { n: 1 } };
    expect(fromForQuerySlot(query)).toEqual({ unbound_query: query });
  });
});
