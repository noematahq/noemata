import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { RollupRefusalCode } from '@noemata/db/resources/resource_use.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { createTestClient } from '../../testing/test_client.ts';
import {
  expectRead,
  readsRaw,
  RollupDifferential,
  routes,
} from '../../testing/rollup_differential.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';

const MINUTE = 60_000;
const WINDOW_START = Date.UTC(2026, 0, 1, 0, 0, 0);
const WINDOW_END = WINDOW_START + 30 * MINUTE;
const COST = 'claude_code.cost.usage';
const TOKENS = 'claude_code.token.usage';
const DECLARATION = '@frames/views/usage/acceleration.resources.json#usage/1m';

const counter = (where: string) => ({
  counter: { value: 'Value', where, temporality: 'delta' as const },
});
const SCALARS = {
  Model: "Attributes['model']",
  Cost: counter(`MetricName = '${COST}'`),
  Tokens: counter(`MetricName = '${TOKENS}'`),
  InputTokens: counter(`MetricName = '${TOKENS}' AND Attributes['type'] = 'input'`),
};

/** Input accepted by `structuredQueryToNode`. */
type Query = Parameters<typeof structuredQueryToNode>[0];

const byModel = (...measures: string[]): Query => ({
  select: ['Model', ...measures],
  from: 'metrics',
  group_by: ['Model'],
  order_by: { by: { Model: 'asc' } },
});
const QUERIES = {
  cost: byModel('Cost'),
  costAndTokens: byModel('Cost', 'Tokens'),
  inputTokens: byModel('InputTokens'),
  totals: { select: ['Cost', 'Tokens', 'InputTokens'], from: 'metrics' },
  models: byModel(),
} satisfies Record<string, Query>;

interface Scenario {
  rollup: {
    dimensions: string[];
    measures: (string | { as: Record<string, string> })[];
    where?: string;
  };
  /** Dimension expressions in their stored order. */
  dimensions: string[];
  /** The materialized view's row filter. */
  where: string;
  /** Queries that read the raw table, with their rollup refusal codes. */
  raw: Partial<Record<keyof typeof QUERIES, RollupRefusalCode>>;
}

const SERVICE = "ServiceName = 'claude-code'";
const MEASURES = ['Cost', 'Tokens', 'InputTokens'];
const SCENARIOS: [string, Scenario][] = [
  [
    'measures alone',
    {
      rollup: { dimensions: ['Model'], measures: MEASURES },
      dimensions: [
        "Attributes['type'] = 'input'",
        `MetricName = '${COST}'`,
        `MetricName = '${TOKENS}'`,
        'Model',
      ],
      where: `${SERVICE} AND (MetricName = '${COST}' OR MetricName = '${TOKENS}')`,
      raw: { models: 'rollup_filter' },
    },
  ],
  [
    'a dimension that computes some filters',
    {
      rollup: { dimensions: ['MetricName', 'Model'], measures: MEASURES },
      dimensions: ["Attributes['type'] = 'input'", 'MetricName', 'Model'],
      where: `${SERVICE} AND (MetricName = '${COST}' OR MetricName = '${TOKENS}')`,
      raw: { models: 'rollup_filter' },
    },
  ],
  [
    'a rollup filter that fixes the measure filter',
    {
      rollup: { dimensions: ['Model'], measures: ['Cost'], where: `MetricName = '${COST}'` },
      dimensions: ['Model'],
      where: `${SERVICE} AND MetricName = '${COST}'`,
      raw: {
        costAndTokens: 'rollup_filter',
        inputTokens: 'rollup_filter',
        models: 'rollup_filter',
        totals: 'rollup_filter',
      },
    },
  ],
  [
    'a measure that reads every row',
    {
      rollup: { dimensions: ['Model'], measures: [...MEASURES, { as: { Samples: 'count()' } }] },
      dimensions: [
        "Attributes['type'] = 'input'",
        `MetricName = '${COST}'`,
        `MetricName = '${TOKENS}'`,
        'Model',
      ],
      where: SERVICE,
      raw: {},
    },
  ],
];

/** Rollups that store measures with filters, compared with the raw reads of the same queries. */
describe.each(SCENARIOS)(
  'a rollup of filtered measures: %s (ClickHouse integration)',
  (_, scenario) => {
    let client: ClickHouseClientLike;
    let source = '';
    let differential: RollupDifferential;

    beforeAll(async () => {
      client = createTestClient();
      source = uniqueTestPrefix('otel_measure_filters');
      await client.command({
        query: `CREATE TABLE ${source} (
        TimeUnix DateTime64(9, 'UTC'), ServiceName LowCardinality(String),
        MetricName LowCardinality(String), Attributes Map(LowCardinality(String), String),
        Value Float64
      ) ENGINE = MergeTree ORDER BY (ServiceName, MetricName, TimeUnix)`,
      });
      const models = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5', ''];
      const metrics = [
        COST,
        TOKENS,
        TOKENS,
        'claude_code.session.count',
        'claude_code.commit.count',
      ];
      const rows: Record<string, unknown>[] = [];
      for (let at = WINDOW_START, k = 0; at < WINDOW_END; at += 7_000, k++) {
        const metric = metrics[k % metrics.length]!;
        // Haiku has token rows and no cost rows. Session and commit rows name the model `other`.
        const model = models[k % models.length]!;
        const attributes: Record<string, string> =
          metric === COST
            ? { model: model === 'claude-haiku-4-5' ? 'claude-opus-5-5' : model }
            : metric === TOKENS
              ? { model, type: k % 3 === 0 ? 'input' : 'output' }
              : { model: 'other' };
        rows.push({
          TimeUnix: new Date(at).toISOString().replace('T', ' ').replace('Z', ''),
          ServiceName: k % 13 === 0 ? 'other' : 'claude-code',
          MetricName: metric,
          Attributes: attributes,
          Value: 1 + (k % 5),
        });
      }
      differential = await RollupDifferential.create({
        client,
        source,
        frame: 'views/usage',
        // The materialized view fills the rollup from every row.
        cutoverMs: 0,
        backfillFromMs: 0,
        insert: async (phase) => {
          if (phase === 'after') {
            await client.insert({ table: source, values: rows, format: 'JSONEachRow' });
          }
        },
        files: {
          '@frames/views/usage.frame.json': {
            view: {
              tables: {
                metrics: {
                  table: { from: source, timestamp: 'TimeUnix', where: SERVICE, with: SCALARS },
                },
              },
            },
          },
          '@frames/views/usage/acceleration.resources.json': {
            resources: {
              usage: {
                enabled: true,
                rollup: {
                  from: 'metrics',
                  ...scenario.rollup,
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

    const CONTEXT: DBQueryContext = {
      timerange: { start: WINDOW_START, end: WINDOW_END },
      resolution: { interval: { value: 5, unit: 'minutes' } },
      interval: { value: 5, unit: 'minutes' },
    };

    it('stores the measure filters no dimension computes and keeps the measured rows', () => {
      const shape = differential.shapes.get(DECLARATION)!;
      expect({
        dimensions: shape.dimensions.map(
          (dimension) => clickhouseDialect.render(dimension.insert).sql,
        ),
        where:
          shape.rowWhere === undefined ? undefined : clickhouseDialect.render(shape.rowWhere).sql,
      }).toEqual({ dimensions: scenario.dimensions, where: scenario.where });
    });

    it.each(Object.entries(QUERIES))(
      'returns the rows the raw table returns for %s',
      async (name, query) => {
        const result = await differential.compare(structuredQueryToNode(query), CONTEXT);
        expect(result.raw.rows.length).toBeGreaterThan(0);
        const code = scenario.raw[name as keyof typeof QUERIES];
        expectRead(differential, code === undefined ? routes() : readsRaw(code), result);
      },
    );
  },
);
