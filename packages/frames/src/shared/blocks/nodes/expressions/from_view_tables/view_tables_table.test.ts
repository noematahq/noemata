import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import {
  derivedViewTableOf,
  viewOfTables,
  viewTableOf,
} from '../../../../testing/view_fixtures.ts';
import type { ScalarFixture } from '../../../../testing/view_fixtures.ts';
import { viewTablesTable } from './view_tables_table.ts';

const traces = viewTableOf('traces', {
  table: 'otel_traces',
  timestamp: q.cached.syntax.expression('Timestamp'),
  scalars: new Map<string, ScalarFixture>([
    ['TraceId', { expression: 'TraceId', title: 'Trace ID' }],
    ['ServiceName', { expression: 'ServiceName', title: 'Service' }],
  ]),
});

const entries = derivedViewTableOf('entry_requests', traces, {
  where: q.cached.syntax.expression('IsEntrySpan'),
  scalars: new Map<string, ScalarFixture>([
    ['Operation', { expression: 'SpanName', title: 'Operation' }],
  ]),
});

const metrics = viewTableOf('metrics', {
  table: 'otel_metrics_sum',
  timestamp: q.cached.syntax.expression('TimeUnix'),
  timeseries: { identity: [q.cached.syntax.expression('ServiceName')] },
  scalars: new Map<string, ScalarFixture>([
    ['ServiceName', { expression: 'ServiceName', title: 'Service' }],
  ]),
});

describe('viewTablesTable', () => {
  test('lists each table with its kind and scalars', () => {
    expect(viewTablesTable(viewOfTables([traces, entries, metrics])).toRecords()).toEqual([
      {
        Table: 'traces',
        Kind: 'table',
        Scalars: ['TraceId', 'ServiceName'],
      },
      {
        Table: 'entry_requests',
        Kind: 'table',
        Scalars: ['TraceId', 'ServiceName', 'Operation'],
      },
      {
        Table: 'metrics',
        Kind: 'timeseries',
        Scalars: ['ServiceName'],
      },
    ]);
  });

  test('returns the columns when the view has no tables', () => {
    const table = viewTablesTable(viewOfTables([]));
    expect({ rows: table.numRows, columns: table.names }).toEqual({
      rows: 0,
      columns: ['Table', 'Kind', 'Scalars'],
    });
  });
});
