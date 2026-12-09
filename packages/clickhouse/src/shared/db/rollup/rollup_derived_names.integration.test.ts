import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { q } from '@noemata/sql/query_node.ts';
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

const MINUTE = 60_000;
const START = Date.UTC(2026, 0, 1);
const END = START + 30 * MINUTE;

/** The window of whole 5-minute buckets, and one whose ends read raw rows. */
const WINDOWS: readonly [string, DBQueryContext, RollupIntent][] = [
  [
    'whole buckets',
    {
      timerange: { start: START, end: END },
      interval: { value: 5, unit: 'minutes' },
      resolution: { interval: { value: 5, unit: 'minutes' } },
    },
    routes('none'),
  ],
  [
    'raw edges',
    {
      timerange: { start: START + 17_000, end: END - 23_000 },
      interval: { value: 5, unit: 'minutes' },
      resolution: { interval: { value: 5, unit: 'minutes' } },
    },
    routes('both'),
  ],
];

/** Scalars that read only the stored map `Attributes`, directly or through each other. */
const DERIVED = {
  Device: "Attributes['device']",
  Mode: "Attributes['mode']",
  ReadOnly: "Mode = 'ro'",
  // One row per key of the stored map: the body changes the number of rows.
  AttributeKey: 'arrayJoin(mapKeys(Attributes))',
};

/** Levels that read a derived scalar whose body calls `arrayJoin`. */
const ARRAY_JOIN: readonly (readonly [string, string])[] = [
  [
    'a group by an arrayJoin scalar',
    'SELECT AttributeKey, Samples, MaxValue FROM samples GROUP BY AttributeKey ORDER BY AttributeKey',
  ],
  [
    'a filter by an arrayJoin scalar',
    "SELECT Host, Samples, MaxValue FROM samples WHERE AttributeKey = 'mode' GROUP BY Host ORDER BY Host",
  ],
  [
    'a counter grouped by an arrayJoin scalar',
    'SELECT AttributeKey, ReadOnlyValue, Samples FROM samples GROUP BY AttributeKey ORDER BY AttributeKey',
  ],
  [
    'a series measure grouped by an arrayJoin scalar',
    'SELECT Host, AttributeKey, UsedShare FROM hosts GROUP BY Host, AttributeKey ORDER BY Host, AttributeKey',
  ],
];

/**
 * Rollups of host samples read by names they do not list: a scalar over two
 * stored measures, which the view table classifies as an aggregate once it
 * lowers the measures, and scalars that the stored dimensions define.
 */
describe('rollup reads of names a rollup does not list (ClickHouse integration)', () => {
  const source = uniqueTestPrefix('derived_names');
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;

  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${source} (
        TimeUnix DateTime64(9, 'UTC'), Host String, MetricName String,
        Attributes Map(String, String), Value Float64
      ) ENGINE = MergeTree ORDER BY (Host, TimeUnix)`,
    });
    const rows: Record<string, unknown>[] = [];
    const devices = [
      { device: 'sda', mode: 'rw' },
      { device: 'sdb', mode: 'ro' },
      { device: 'nvme0', mode: 'rw' },
    ];
    for (let at = START, k = 0; at < END; at += 10_000, k++) {
      for (const [h, host] of ['alpha', 'beta'].entries()) {
        for (const [d, { device, mode }] of devices.entries()) {
          if ((k + h + d) % 4 === 0) {
            continue;
          }
          const attributes = { device, mode };
          const timestamp = new Date(at + h * 1_000 + d * 100)
            .toISOString()
            .replace('T', ' ')
            .replace('Z', '');
          rows.push(
            {
              TimeUnix: timestamp,
              Host: host,
              MetricName: 'total',
              Attributes: attributes,
              Value: 1000 + 100 * d,
            },
            {
              TimeUnix: timestamp,
              Host: host,
              MetricName: 'used',
              Attributes: attributes,
              Value: (k * 37 + h * 11 + d * 7) % 900,
            },
          );
        }
      }
    }
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/hosts',
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
        }
      },
      files: {
        '@frames/views/hosts.frame.json': {
          view: {
            tables: {
              hosts: {
                timeseries: {
                  from: source,
                  timestamp: 'TimeUnix',
                  identity: ['Host', 'MetricName', 'Attributes'],
                  with: {
                    Used: {
                      level: { value: 'Value', where: "MetricName = 'used'", combine: 'sum' },
                    },
                    Total: {
                      level: { value: 'Value', where: "MetricName = 'total'", combine: 'sum' },
                    },
                    UsedShare: 'Used / nullif(Total, 0)',
                    ...DERIVED,
                  },
                },
              },
              samples: {
                table: {
                  from: source,
                  timestamp: 'TimeUnix',
                  with: {
                    Samples: 'count()',
                    MaxValue: 'max(Value)',
                    ReadOnlyValue: {
                      counter: {
                        value: 'Value',
                        where: "Attributes['mode'] = 'ro'",
                        temporality: 'delta',
                      },
                    },
                    ...DERIVED,
                  },
                },
              },
              // A conjunct equal to the filter of `ReadOnlyValue`, which `ModeKey` computes.
              read_only: { table: { from: 'samples', where: "Attributes['mode'] = 'ro'" } },
              // A scalar of the expression the dimension `ModeKey` stores under `as`.
              keyed: { table: { from: 'samples', with: { ModeKey: "Attributes['mode']" } } },
            },
          },
        },
        '@frames/views/hosts/acceleration.resources.json': {
          resources: {
            levels: {
              enabled: true,
              rollup: {
                from: 'hosts',
                dimensions: ['Host', 'MetricName', 'Attributes'],
                measures: ['Used', 'Total'],
                variants: { '1m': { grain: '1m' } },
              },
            },
            // `ModeKey` computes the filter of `ReadOnlyValue`, so no filter column stores it.
            modes: {
              enabled: true,
              rollup: {
                from: 'samples',
                dimensions: ['Host', { as: { ModeKey: "Attributes['mode']" } }],
                measures: ['ReadOnlyValue', 'Samples'],
                variants: { '1m': { grain: '1m' } },
              },
            },
            counts: {
              enabled: true,
              rollup: {
                from: 'samples',
                dimensions: ['Host', 'Attributes'],
                measures: ['Samples', 'MaxValue'],
                variants: { '1m': { grain: '1m' } },
              },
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

  it.each(
    WINDOWS.flatMap(([window, context, intent]) =>
      [
        [
          'a scalar over stored measures',
          'SELECT Host, UsedShare FROM hosts GROUP BY Host ORDER BY Host',
        ],
        [
          'a scalar over stored measures per bucket',
          'SELECT _time_bucket, Host, UsedShare FROM hosts GROUP BY _time_bucket, Host ORDER BY _time_bucket, Host',
        ],
        [
          'a group by a scalar of a stored map',
          'SELECT Device, Samples, MaxValue FROM samples GROUP BY Device ORDER BY Device',
        ],
        [
          'a filter by a scalar over another derived scalar',
          'SELECT Host, Samples FROM samples WHERE ReadOnly GROUP BY Host ORDER BY Host',
        ],
        [
          'a measure whose filter a dimension under as computes',
          'SELECT Host, ReadOnlyValue FROM samples GROUP BY Host ORDER BY Host',
        ],
        [
          'a table that adds the condition of a measure filter',
          'SELECT Host, Samples, ReadOnlyValue FROM read_only GROUP BY Host ORDER BY Host',
        ],
        [
          'a table that defines a dimension under its own scalar',
          'SELECT ModeKey, Samples FROM keyed GROUP BY ModeKey ORDER BY ModeKey',
        ],
        [
          'a series measure grouped and filtered by derived scalars',
          'SELECT Host, Device, UsedShare FROM hosts WHERE NOT ReadOnly GROUP BY Host, Device ORDER BY Host, Device',
        ],
      ].map(([name, sql]) => [`${name} over ${window}`, sql!, context, intent] as const),
    ),
  )('returns the raw rows for %s', async (_, sql, context, intent) => {
    const result = await differential.compare(dialect.parseOrThrow(q.uncached, sql), context);
    expect(result.raw.rows.length).toBeGreaterThan(1);
    expectRead(differential, intent, result);
  });

  // `arrayJoin` gives each row one row per element, which the ClickHouse catalog reports as
  // non-deterministic, so the target defines no scalar that calls it.
  it.each(
    WINDOWS.flatMap(([window, context]) =>
      ARRAY_JOIN.map(([name, sql]) => [`${name} over ${window}`, sql, context] as const),
    ),
  )('reads raw rows for %s', async (_, sql, context) => {
    const result = await differential.compare(dialect.parseOrThrow(q.uncached, sql), context);
    expect(result.raw.rows.length).toBeGreaterThan(1);
    expectRead(differential, readsRaw('dimension'), result);
  });

  it.each(WINDOWS)(
    'returns the raw rows for a page filter by a derived scalar over %s',
    async (_, context, intent) => {
      const result = await differential.compare(
        dialect.parseOrThrow(
          q.uncached,
          'SELECT Host, Mode, Samples FROM samples GROUP BY Host, Mode ORDER BY Host, Mode',
        ),
        { ...context, filters: [{ expression: "Device = 'sda'" }] },
      );
      expect(result.raw.rows.length).toBeGreaterThan(1);
      expectRead(differential, intent, result);
    },
  );
});
