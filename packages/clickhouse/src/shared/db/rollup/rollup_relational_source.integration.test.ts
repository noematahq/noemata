import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect as dialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ViewTableFrom } from '@noemata/frames-schema/view/view_from.ts';
import { q } from '@noemata/sql/query_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  reachesNoRollup,
  RollupDifferential,
  routes,
  type RollupIntent,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const START = Date.UTC(2026, 0, 1);
const CONTEXT = {
  timerange: { start: START, end: START + 180_000 },
  interval: { value: 1, unit: 'minutes' } as const,
  resolution: { interval: { value: 1, unit: 'minutes' } as const },
};

/** Equivalent spellings of the samples of `table`, including a SQL body whose physical table the dialect resolves. */
function relations(table: string): Record<string, ViewTableFrom> {
  return {
    direct: table,
    structured: { query: { from: table, select: ['Time', 'Host', 'Value'] } },
    sql: { query: `SELECT Time, Host, Value FROM ${table}` },
    selector: { query: { from: table, select: ['Time', 'Host', "COLUMNS('^Value$')"] } },
    nested: {
      query: {
        from: { query: { from: table, select: ['Time', 'Host', 'Value'] } },
        select: ['Time', 'Host', 'Value'],
      },
    },
  };
}

/** A view table of host samples over `from`, with a delta counter and its rate. */
function samples(from: ViewTableFrom) {
  return {
    timeseries: {
      from,
      timestamp: 'Time',
      identity: ['Host'],
      with: {
        Count: { counter: { value: 'Value', temporality: 'delta' as const, nullable: false } },
        Rate: { rate: { of: 'Count' } },
      },
    },
  };
}

/**
 * A rollup of the direct view table over a source that stores `Value`, and
 * over one whose `Value` is an `ALIAS` column. The other spellings read the
 * same rows through a tagged `from`, which cannot host a rollup and reaches no
 * declaration of another table.
 */
describe.each([false, true])('rates over relational sources with alias=%s', (alias) => {
  let client: ClickHouseClientLike;
  let differential: RollupDifferential;
  const source = uniqueTestPrefix(`relational_rate_samples_${alias ? 'alias' : 'stored'}`);
  const spellings = relations(source);

  beforeAll(async () => {
    client = createTestClient();
    await client.command({
      query: `CREATE TABLE ${source} (Time DateTime64(3, 'UTC'), Host String, ${alias ? 'Physical UInt64, Value UInt64 ALIAS Physical' : 'Value UInt64'}) ENGINE = MergeTree ORDER BY (Host, Time)`,
    });
    differential = await RollupDifferential.create({
      client,
      source,
      frame: 'views/data',
      // The materialized view fills the rollup from every row.
      cutoverMs: 0,
      backfillFromMs: 0,
      insert: async (phase) => {
        if (phase === 'after') {
          await client.insert({
            table: source,
            format: 'JSONEachRow',
            clickhouse_settings: { date_time_input_format: 'best_effort' },
            values: Array.from({ length: 18 }, (_, index) => ({
              Time: new Date(START + index * 10_000).toISOString(),
              Host: index % 2 ? 'a' : 'b',
              [alias ? 'Physical' : 'Value']: index + 1,
            })),
          });
        }
      },
      files: {
        '@frames/views/data.frame.json': {
          view: {
            tables: Object.fromEntries(
              Object.entries(spellings).map(([name, from]) => [name, samples(from)]),
            ),
          },
        },
        '@frames/views/data/acceleration.resources.json': {
          resources: {
            rate: {
              enabled: true,
              rollup: {
                from: 'direct',
                dimensions: ['Host'],
                measures: ['Rate'],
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
    Object.keys(spellings)
      // A direct source's SELECT * does not expose ALIAS columns.
      .filter((name) => !alias || name !== 'direct'),
  )('executes equivalent %s rates across aligned and partial windows', async (name) => {
    for (const bucketed of [false, true]) {
      for (const partial of [false, true]) {
        const group = bucketed ? 'Host, _time_bucket' : 'Host';
        const result = await differential.compare(
          dialect.parseOrThrow(
            q.uncached,
            `SELECT ${group}, Rate FROM ${name} GROUP BY ${group} ORDER BY ${group}`,
          ),
          {
            ...CONTEXT,
            timerange: {
              start: START + (partial ? 5_000 : 0),
              end: CONTEXT.timerange.end - (partial ? 5_000 : 0),
            },
          },
        );
        expect(result.raw.rows.length).toBeGreaterThan(0);
        const intent: RollupIntent =
          name === 'direct' ? routes(partial ? 'both' : 'none') : reachesNoRollup();
        expectRead(differential, intent, result);
      }
    }
  });
});
