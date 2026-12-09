import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;

/** View scalars available to queries. */
const SCALARS = {
  IsError: "StatusCode = 'Error'",
  Requests: 'count()',
  SlowRequests: 'countIf(Duration > 300)',
  Host: "anyIf(HostName, HostName != '')",
};

type Rollup = {
  dimensions: (string | { as: Record<string, string> })[];
  measures: (string | { as: Record<string, string> })[];
};

/** Equivalent rollups declared with inline definitions and with view scalar names. */
const ROLLUPS: [string, Rollup][] = [
  [
    'inline scalar definitions',
    {
      dimensions: ['ServiceName', { as: { Failed: "StatusCode = 'Error'" } }],
      measures: [
        {
          as: {
            Hits: 'count()',
            Slow: 'countIf(Duration > 300)',
            SeenHost: "anyIf(HostName, HostName != '')",
          },
        },
      ],
    },
  ],
  [
    'view scalar names',
    {
      dimensions: ['ServiceName', 'IsError'],
      measures: ['Requests', 'SlowRequests', 'Host'],
    },
  ],
];

/** Equivalent queries that read view scalar names and inline expressions. */
const QUERIES: Record<string, Query> = {
  'view scalar names': {
    select: ['ServiceName', 'IsError', 'Requests', 'SlowRequests', 'Host'],
    from: 'spans',
    group_by: ['ServiceName', 'IsError'],
    order_by: { by: { ServiceName: 'asc', IsError: 'asc' } },
  },
  'inline expressions': {
    select: [
      'ServiceName',
      { as: { Failed: "StatusCode = 'Error'" } },
      {
        as: {
          Hits: 'count()',
          Slow: 'countIf(Duration > 300)',
          SeenHost: "anyIf(HostName, HostName != '')",
        },
      },
    ],
    from: 'spans',
    group_by: ['ServiceName', 'Failed'],
    order_by: { by: { ServiceName: 'asc', Failed: 'asc' } },
  },
  'inline aggregates': {
    select: [
      'ServiceName',
      'IsError',
      {
        as: {
          Hits: 'count()',
          Slow: 'countIf(Duration > 300)',
          SeenHost: "anyIf(HostName, HostName != '')",
        },
      },
    ],
    from: 'spans',
    group_by: ['ServiceName', 'IsError'],
    order_by: { by: { ServiceName: 'asc', IsError: 'asc' } },
  },
};

/**
 * What each query reads from each rollup. A name the rollup declares answers
 * a level outside an aggregate; a grouped expression or a grouped alias's item
 * whose names fail reads the dimension of its definition key. An inline
 * aggregate reads the states the rollup stores.
 */
const INTENTS: Record<string, Record<string, RollupIntent>> = {
  'inline scalar definitions': {
    // The select item `IsError` without an alias would read as `Failed` and change its output column name.
    'view scalar names': readsRaw('output_name'),
    'inline expressions': routes(),
    'inline aggregates': readsRaw('output_name'),
  },
  'view scalar names': {
    'view scalar names': routes(),
    // The item `StatusCode = 'Error' AS Failed` reads the dimension `IsError` of its definition.
    'inline expressions': routes(),
    // The rollup stores the states the inline aggregates read.
    'inline aggregates': routes(),
  },
};

describe.each(ROLLUPS)('a rollup declared with %s (ClickHouse integration)', (name, rollup) => {
  let client: ClickHouseClientLike;
  let source = '';
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    source = uniqueTestPrefix('otel_inline_source');
    await client.command({
      query: `CREATE TABLE ${source} (
        Timestamp DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        StatusCode LowCardinality(String), Duration Float64, HostName String
      ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
    });
    const rows: Record<string, unknown>[] = [];
    for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 10_000, k++) {
      const service = k % 3 === 0 ? 'cart' : 'checkout';
      rows.push({
        Timestamp: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
        ServiceName: service,
        StatusCode: k % 5 === 0 ? 'Error' : 'Ok',
        Duration: (k * 37) % 400,
        // Some rows have no host; all nonempty host values identify the service.
        HostName: k % 4 === 0 ? '' : `${service}-host`,
      });
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/spans',
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
        }
      },
      files: {
        '@frames/views/spans.frame.json': {
          view: {
            tables: {
              spans: { table: { from: source, timestamp: 'Timestamp', with: SCALARS } },
            },
          },
        },
        '@frames/views/spans/acceleration.resources.json': {
          resources: {
            by_status: {
              enabled: true,
              rollup: { from: 'spans', ...rollup, variants: { '1m': { grain: '1m' } } },
            },
          },
        },
      },
    });
  });

  afterAll(async () => {
    await differential?.[Symbol.asyncDispose]();
    await client.command({ query: `DROP TABLE IF EXISTS ${source}` });
    await client.close();
  });

  const CONTEXT: DBQueryContext = {
    timerange: { start: WINDOW_START, end: WINDOW_END },
    resolution: { interval: { value: 5, unit: 'minutes' } },
    interval: { value: 5, unit: 'minutes' },
  };

  it.each(Object.entries(QUERIES))(
    'returns the raw rows for a query that reads %s',
    async (query, definition) => {
      const result = await differential.compare(structuredQueryToNode(definition), CONTEXT);
      expect(result.raw.rows.length).toBeGreaterThan(0);
      expectRead(differential, INTENTS[name]![query]!, result);
    },
  );
});
