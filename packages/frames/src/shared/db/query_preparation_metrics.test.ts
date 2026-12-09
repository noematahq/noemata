import { afterEach, expect, it, vi } from 'vitest';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q } from '@noemata/sql/query_node.ts';
import * as telemetry from '@noemata/telemetry';

afterEach(() => {
  vi.restoreAllMocks();
});

it('counts hits, misses and bypasses at the actual cache boundaries', () => {
  const record = vi.spyOn(telemetry, 'recordQueryCacheLookup');
  const parse = vi.spyOn(telemetry, 'measureQueryParse');
  const dialect = new ClickHouseDialect();
  // A new table, so the first parse of each text misses.
  const { cached } = q.table();
  dialect.parseExpressionOrThrow(cached, 'metrics_test_column + 7919');
  dialect.parseExpressionOrThrow(cached, 'metrics_test_column + 7919');
  dialect.parseExpressionOrThrow(cached, '{x:Int64} + 7907', { x: 1 });
  dialect.parseExpressionOrThrow(cached, '{x:Int64} + 7907', { x: 2 });
  dialect.parseExpressionOrRaw(cached, 'invalid @');
  dialect.parseExpressionOrRaw(cached, 'invalid @');
  dialect.scanPlaceholders('{x:Int64}');
  dialect.scanPlaceholders('{x:Int64}');
  dialect.scanPlaceholders('1');
  const nodes = record.mock.calls.filter(([cache]) => cache === 'node');
  // The first parse of `metrics_test_column + 7919` builds three cached nodes. A parse with a
  // bound value caches its literal and builds the sum, which holds the value, uncached.
  expect(nodes).toEqual([
    ['node', 'miss'],
    ['node', 'miss'],
    ['node', 'miss'],
    ['node', 'miss'],
    ['node', 'bypass'],
    ['node', 'hit'],
    ['node', 'bypass'],
  ]);
  expect(record.mock.calls.filter(([cache]) => cache !== 'node')).toEqual([
    ['expression', 'miss'],
    ['expression', 'hit'],
    ['expression', 'miss'],
    ['expression', 'hit'],
    ['expression', 'miss'],
    ['expression', 'hit'],
  ]);
  // The two bound parses share one parse of their text.
  expect(parse.mock.calls.map(([position]) => position)).toEqual([
    'expression',
    'expression',
    'expression',
  ]);
});
