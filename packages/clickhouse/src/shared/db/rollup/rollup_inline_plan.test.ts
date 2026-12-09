import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { relationResources } from '@noemata/frames/shared/db/resources/relation_resources.ts';
import {
  rollupOffer,
  type RollupInlinePlanResult,
  type RollupOfferPlan,
} from '@noemata/frames/shared/db/resources/rollup_offer.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { ClickHouseRollupInlinePlanner } from './rollup_inline_plan.ts';
import { clickhouseRollupOffer } from './rollup_offer_plan.ts';

const DEPLOYMENT = 'noemata_test';

const SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            IsError: "StatusCode = 'Error'",
            OnHost: "ResourceAttributes['host.name'] = {HostName:String}",
            Requests: 'count()',
            Errors: "countIf(StatusCode = 'Error')",
            Latency: 'quantile(0.95)(Duration)',
            Sessions: "uniq(SpanAttributes['session.id'])",
            MeanDuration: 'avg(Duration)',
          },
        },
      },
    },
  },
};

const ROLLUPS: ResourcesFileDefinition = {
  resources: {
    red: {
      enabled: true,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName'],
        measures: ['Requests', 'Errors', 'Latency', 'Sessions', 'MeanDuration'],
        variants: { '1m': { grain: '1m' } },
      },
    },
  },
};

/** The level's view table, its spec and the planned offer of the rollup over it. */
async function fixture() {
  const files = {
    '@frames/views/spans.frame.json': SPANS,
    '@frames/views/spans/acceleration.resources.json': ROLLUPS,
  };
  const store = await (
    await createFrameFixture(files)
  ).store({
    dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
    resources: {
      deployment: DEPLOYMENT,
      dialect: clickhouseViewDialect,
      supports: () => ({ ok: true }),
      projectionItem,
      columnType: clickhouseColumnType,
      columnCodec: clickhouseColumnCodec,
      indexType: clickhouseIndexType,
    },
  });
  const route = await store.resolveResourceInvocation('views/spans');
  const declared = route.parameterized.relations.get('spans')!;
  const [red] = relationResources(declared.viewRelation);
  const offer = rollupOffer(red!, (resource) => clickhouseRollupOffer(resource, DEPLOYMENT))!;
  return { planner: new ClickHouseRollupInlinePlanner(declared.lower()), plan: offer.planned };
}

/** `sql` parsed as an expression of the level. */
function call(sql: string): NodeRead<QueryExpressionNode> {
  return NodeRead.of(clickhouseDialect.parseExpressionOrRaw(q.uncached, sql));
}

/**
 * A plan as plain rows: each state's planned column with the stored column
 * of `plan` that holds it, and the read over the stored columns.
 */
function serialize(result: RollupInlinePlanResult, plan: RollupOfferPlan) {
  if ('refused' in result) {
    return { refused: result.refused };
  }
  const renames = new Map<string, string>();
  const states = result.plan.states.map(({ column, key }) => {
    const stored = plan.storedState(key);
    if (stored !== undefined) {
      renames.set(column, stored);
    }
    return `${column} -> ${stored ?? 'not stored'}`;
  });
  return {
    states,
    read: clickhouseDialect.render(result.plan.read(renames)).sql,
    requires: result.plan.requires,
  };
}

describe('ClickHouseRollupInlinePlanner', () => {
  it('plans each aggregate call into the states a rollup stores and reads them back', async () => {
    const { planner, plan } = await fixture();
    const calls = [
      'count()',
      'countIf(IsError)',
      "countIf(StatusCode = 'Error')",
      'quantile(0.95)(Duration)',
      "uniq(SpanAttributes['session.id'])",
      'avg(Duration)',
      'max(Duration)',
      'countIf(OnHost)',
      'quantileExact(0.95)(Duration)',
      'uniqExact(TraceId)',
      'count(DISTINCT TraceId)',
    ];
    expect(
      Object.fromEntries(calls.map((text) => [text, serialize(planner.plan(call(text)), plan)])),
    ).toMatchInlineSnapshot(`
      {
        "avg(Duration)": {
          "read": "sum(MeanDuration__0_sum) / sum(MeanDuration__0_count)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0_sum -> MeanDuration__0_sum",
            "__nm_inline__0_count -> MeanDuration__0_count",
          ],
        },
        "count()": {
          "read": "sum(Requests__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> Requests__0",
          ],
        },
        "count(DISTINCT TraceId)": {
          "refused": "\`countDistinct(TraceId)\`: countDistinct has no rollup state",
        },
        "countIf(IsError)": {
          "read": "sum(Errors__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> Errors__0",
          ],
        },
        "countIf(OnHost)": {
          "read": "sum(__nm_inline__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> not stored",
          ],
        },
        "countIf(StatusCode = 'Error')": {
          "read": "sum(Errors__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> Errors__0",
          ],
        },
        "max(Duration)": {
          "read": "max(__nm_inline__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> not stored",
          ],
        },
        "quantile(0.95)(Duration)": {
          "read": "quantileDDMerge(0.01, 0.95)(Latency__0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> Latency__0",
          ],
        },
        "quantileExact(0.95)(Duration)": {
          "refused": "\`quantileExact(0.95)(Duration)\`: quantileExact over a quantileDD state",
        },
        "uniq(SpanAttributes['session.id'])": {
          "read": "coalesce(uniqCombinedMerge(Sessions__0), 0)",
          "requires": {
            "nonNullable": [],
            "window": false,
            "within": null,
          },
          "states": [
            "__nm_inline__0 -> Sessions__0",
          ],
        },
        "uniqExact(TraceId)": {
          "refused": "\`uniqExact(TraceId)\`: uniqExact over a uniqCombined state",
        },
      }
    `);
  });
});

describe('ClickHouseRollupInlinePlanner.definitionKey', () => {
  it('keys a row expression over the physical columns, and refuses a placeholder, a subquery, a window and a non-deterministic call', async () => {
    const { planner } = await fixture();
    const written = [
      "ResourceAttributes['service.name']",
      'ServiceName',
      'IsError',
      "equals('Error', StatusCode)",
      "StatusCode = 'Ok'",
      'OnHost',
      'Duration >= {min:UInt64}',
      'Duration IN (SELECT 1)',
      'row_number() OVER () > 1',
      'rand() > 1',
      'now() > Timestamp',
    ];
    const keys = written.map((sql) => planner.definitionKey(call(sql)));
    // Each expression as the first expression of the same key, or why it has none.
    expect(
      Object.fromEntries(
        written.map((sql, index) => {
          const key = keys[index];
          return [sql, key === undefined ? 'no key' : written[keys.indexOf(key)]!];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "Duration >= {min:UInt64}": "no key",
        "Duration IN (SELECT 1)": "no key",
        "IsError": "IsError",
        "OnHost": "no key",
        "ResourceAttributes['service.name']": "ResourceAttributes['service.name']",
        "ServiceName": "ResourceAttributes['service.name']",
        "StatusCode = 'Ok'": "StatusCode = 'Ok'",
        "equals('Error', StatusCode)": "IsError",
        "now() > Timestamp": "no key",
        "rand() > 1": "no key",
        "row_number() OVER () > 1": "no key",
      }
    `);
  });
});
