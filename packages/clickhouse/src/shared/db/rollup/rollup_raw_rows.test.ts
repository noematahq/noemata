import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { RollupEdges } from '@noemata/db/resources/resource_use.ts';
import type { InstalledRollupDefinition } from '@noemata/db/resources/installed_resources.ts';
import {
  rollupBucketWhere,
  rollupEdgeRelation,
} from '@noemata/frames/shared/db/resources/rollup_edge_relation.ts';
import {
  RollupBoundNames,
  rollupReadBounds,
} from '@noemata/frames/shared/db/rollup_read_bounds.ts';
import { q } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { ClickHouseRollupRawRows } from './rollup_raw_rows.ts';
import { UnknownRollupColumnError } from './unknown_rollup_column_error.ts';

const build = testInterning.cached;

/** A rollup of spans by service whose dimension definition reads a column another dimension names. */
const DEFINITION: InstalledRollupDefinition = {
  timestamp: q.uncached.ident('Timestamp'),
  dimensions: [
    {
      name: 'ServiceName',
      definition: q.uncached.call('lower', [q.uncached.ident('ServiceName')]),
    },
    { name: 'kind', definition: q.uncached.ident('SpanKind') },
  ],
  where: [
    q.uncached.binary(q.uncached.ident('ParentSpanId'), { equal: {} }, q.uncached.string('')),
  ],
  states: [
    { name: 'requests', definition: q.uncached.call('countState'), merge: 'countMerge' },
    {
      name: 'services',
      definition: q.uncached.call('uniqState', [q.uncached.ident('ServiceName')]),
      merge: 'uniqMerge',
    },
  ],
};

const RAW = new ClickHouseRollupRawRows('otel.otel_traces', DEFINITION, {
  value: 5,
  unit: 'minutes',
});

const TARGET = 'otel.noemata_rollup_spans__01234567';
const COLUMNS = ['_bucket', 'ServiceName', 'requests', 'services'];
const WHERE = [
  q.uncached.binary(q.uncached.ident('ServiceName'), { equal: {} }, q.uncached.string('api')),
];

function sqlOf(edges: RollupEdges): string {
  const bounds = rollupReadBounds(build, edges, new RollupBoundNames(0));
  const node =
    edges === 'none'
      ? build.select({
          items: COLUMNS.map((name) => build.selectItem(build.ident(name))),
          from: build.ident(TARGET.split('.')),
          where: rollupBucketWhere(build, '_bucket', WHERE, bounds.covered),
        })
      : rollupEdgeRelation(build, {
          target: TARGET,
          bucket: '_bucket',
          columns: COLUMNS,
          where: WHERE,
          raw: RAW,
          bounds,
        });
  return clickhouseDialect.render(node).sql;
}

const STORED =
  'SELECT _bucket, ServiceName, requests, services FROM otel.noemata_rollup_spans__01234567 ' +
  "WHERE ServiceName = 'api' AND";
const RAW_SELECT =
  'SELECT __nm_rollup_0 AS _bucket, __nm_rollup_1 AS ServiceName, __nm_rollup_2 AS requests, ' +
  '__nm_rollup_3 AS services FROM (SELECT ' +
  "toStartOfInterval(Timestamp, INTERVAL 5 MINUTE, 'UTC') AS __nm_rollup_0, " +
  'lower(ServiceName) AS __nm_rollup_1, countState() AS __nm_rollup_2, ' +
  'uniqState(ServiceName) AS __nm_rollup_3 ' +
  "FROM otel.otel_traces WHERE ParentSpanId = '' AND";
const RAW_GROUP = "GROUP BY __nm_rollup_0, __nm_rollup_1) WHERE ServiceName = 'api'";

function bucketRange(start: string, end: string): string {
  return (
    `(_bucket >= fromUnixTimestamp64Milli(${start}) AND ` +
    `_bucket < fromUnixTimestamp64Milli(${end}))`
  );
}

function rawRange(start: string, end: string): string {
  return (
    `Timestamp >= fromUnixTimestamp64Milli(${start}) AND ` +
    `Timestamp < fromUnixTimestamp64Milli(${end})`
  );
}

describe('rollupEdgeRelation', () => {
  it('reads whole buckets from the target and raw rows of the edges, as placeholders for each edge shape', () => {
    expect({
      none: sqlOf('none'),
      start: sqlOf('start'),
      end: sqlOf('end'),
      both: sqlOf('both'),
    }).toEqual({
      none: [STORED, bucketRange('{_window_start:Int64}', '{_window_end:Int64}')].join(' '),
      start: [
        STORED,
        bucketRange('{_rollup_covered_start:Int64}', '{_window_end:Int64}'),
        'UNION ALL',
        RAW_SELECT,
        `(${rawRange('{_window_start:Int64}', '{_rollup_covered_start:Int64}')})`,
        RAW_GROUP,
      ].join(' '),
      end: [
        STORED,
        bucketRange('{_window_start:Int64}', '{_rollup_covered_end:Int64}'),
        'UNION ALL',
        RAW_SELECT,
        `(${rawRange('{_rollup_covered_end:Int64}', '{_window_end:Int64}')})`,
        RAW_GROUP,
      ].join(' '),
      both: [
        STORED,
        bucketRange('{_rollup_covered_start:Int64}', '{_rollup_covered_end:Int64}'),
        'UNION ALL',
        RAW_SELECT,
        `(${rawRange('{_window_start:Int64}', '{_rollup_covered_start:Int64}')} OR ` +
          `${rawRange('{_rollup_covered_end:Int64}', '{_window_end:Int64}')})`,
        RAW_GROUP,
      ].join(' '),
    });
  });

  it('names the computed columns past every name the definitions read', () => {
    const raw = new ClickHouseRollupRawRows(
      'otel.otel_traces',
      {
        ...DEFINITION,
        dimensions: [{ name: 'service', definition: q.uncached.ident('__nm_rollup_0') }],
      },
      { value: 5, unit: 'minutes' },
    );
    expect(
      clickhouseDialect.render(raw.read(build, ['service', 'requests'], [], q.uncached.bool(true)))
        .sql,
    ).toBe(
      'SELECT __nm_rollup_1 AS service, __nm_rollup_2 AS requests FROM (SELECT ' +
        '__nm_rollup_0 AS __nm_rollup_1, countState() AS __nm_rollup_2 FROM otel.otel_traces ' +
        "WHERE ParentSpanId = '' AND true GROUP BY __nm_rollup_1)",
    );
  });

  it('refuses a column the rollup does not store', () => {
    const read = () => RAW.read(build, ['missing'], [], q.uncached.bool(true));
    expect(read).toThrow(UnknownRollupColumnError);
  });
});
