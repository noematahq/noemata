import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  InstalledColumn,
  InstalledRollup,
  InstalledResources,
} from '@noemata/db/resources/installed_resources.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { InstalledResourcesNode } from '@noemata/frames/shared/db/resources/installed_resources_node.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import type { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { createPreparingMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { setStatementPolicy } from '@noemata/telemetry';
import { q, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';

const DEPLOYMENT = CLICKHOUSE_COMPILER_DRIVER.deployment;
const MINUTE = 60_000;
/** The time of every read: a day after the start of 2026. */
const NOW = Date.UTC(2026, 0, 2);
/** A window of two hours of whole 5m buckets, a day before {@link NOW}. */
const START = Date.UTC(2026, 0, 1, 0, 0);
const END = START + 120 * MINUTE;

const SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            ServiceLower: "lower(ResourceAttributes['service.name'])",
            Route: "SpanAttributes['http.route']",
            Requests: 'count()',
            Errors: "countIf(StatusCode = 'Error')",
            ErrorRate: 'Errors / Requests',
            ExactLatency: 'quantileExact(0.95)(Duration)',
            ErrorTime: {
              counter: { value: 'Duration', where: "StatusCode = 'Error'", temporality: 'delta' },
            },
          },
        },
      },
      api: { table: { from: 'spans', where: "ServiceName = 'api'" } },
      routed: { table: { from: 'spans', where: "Route = '/checkout'" } },
      ended: { table: { from: 'spans', timestamp: 'EndTime' } },
      errors: { table: { from: 'spans', where: "StatusCode = 'Error'" } },
      flagged: { table: { from: 'spans', with: { IsError: "StatusCode = 'Error'" } } },
    },
  },
};

const ROLLUPS: ResourcesFileDefinition = {
  resources: {
    red: {
      enabled: true,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName', 'StatusCode', 'ServiceLower'],
        measures: ['ErrorRate', 'Requests'],
        variants: { '1m': { grain: '1m' }, '5m': { grain: '5m' } },
      },
    },
  },
};

const FRAME = 'views/spans';
const FILES = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': ROLLUPS,
};

/** The rollups of the error time: one with the request count, which keeps every row, and one alone. */
const NARROWED = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      every: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName'],
          measures: ['ErrorTime', 'Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
      timed: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName'],
          measures: ['ErrorTime'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A rollup of a delta counter whose rate reads the series identity, which no level selects. */
const SERIES = {
  '@frames/views/spans.frame.json': {
    view: {
      tables: {
        sums: {
          timeseries: {
            from: 'otel_metrics_sum',
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'MetricName'],
            with: {
              Bytes: {
                counter: {
                  value: 'Value',
                  where: "MetricName = 'bytes'",
                  temporality: 'delta',
                  nullable: false,
                },
              },
              BytesRate: { rate: { of: 'Bytes' } },
            },
          },
        },
      },
    },
  } satisfies FrameDefinition,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      rates: {
        enabled: true,
        rollup: {
          from: 'sums',
          dimensions: ['ServiceName', 'MetricName'],
          measures: ['BytesRate'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A rollup that keeps the rows of errors alone. */
const FILTERED = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      errors: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName'],
          measures: ['Requests'],
          where: "StatusCode = 'Error'",
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A rollup that stores the resource attributes whole, from which the table defines the service names. */
const WHOLE_MAP = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      attributes: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ResourceAttributes', 'StatusCode'],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/**
 * A rollup of the error time and the request count, which keeps every row,
 * whose dimension under `as` computes the error time's filter.
 */
const COMPUTED_FILTER = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      errors: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', { as: { IsError: "StatusCode = 'Error'" } }],
          measures: ['ErrorTime', 'Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** The installed rollups of every enabled variant of `store`, covering `covered` and ready. */
async function installedRollups(
  store: Awaited<ReturnType<typeof fixtureStore>>,
  covered: { fromMs: number; toMs: number },
): Promise<InstalledRollup[]> {
  const { tables, views } = await store.resourceDeclarations();
  const declarations = new Map(
    [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
  );
  const shapes = clickhouseRollupShapes(
    { deployment: DEPLOYMENT, tables: views, declarations },
    DEPLOYMENT,
  );
  return [...shapes].flatMap(([name, derived]): InstalledRollup[] => {
    if (!('shape' in derived)) {
      return [];
    }
    const { shape } = derived;
    return [
      {
        table: shape.target,
        name: shape.stable,
        hash: shape.hash.slice(0, 8),
        grainMs: shape.grainMs,
        nullableColumns: new Set(),
        dimensions: shape.dimensions.map(({ name: dimension, expression }) => ({
          name: dimension,
          expression,
        })),
        measures: new Set(shape.measures.keys()),
        from: null,
        ready: true,
        retired: false,
        covered,
        retentionMs: null,
        definition: shape.definition,
        owner: { declaration: name, frame_id: FRAME },
      },
    ];
  });
}

async function fixtureStore(files: Record<string, unknown> = FILES) {
  const fixture = await createFrameFixture(files as Parameters<typeof createFrameFixture>[0]);
  return fixture.store({
    dialect: clickhouseViewDialect,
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
}

/** The discovery node of `otel_traces` that holds `rollups`. */
function discovery(
  rollups: readonly InstalledRollup[],
  columns: readonly InstalledColumn[] = [],
): InstalledResourcesNode {
  const resources: InstalledResources = {
    ...NO_INSTALLED_RESOURCES,
    rollups,
    columns: new Map(
      columns.map((column) => [definitionKey(column.expression, clickhouseDialect), column]),
    ),
  };
  return new InstalledResourcesNode(resources);
}

/** A compiler and view instance over {@link FILES} whose `otel_traces` discovery is `current.node`. */
async function fixture(
  files: Record<string, unknown> = FILES,
  physical = 'otel_traces',
  columns: readonly InstalledColumn[] = [],
) {
  const store = await fixtureStore(files);
  const rollups = await installedRollups(store, { fromMs: START - 60 * MINUTE, toMs: NOW });
  const current = { node: discovery(rollups, columns) as InstalledResourcesNode | undefined };
  const { invocation } = await store.resolveRouteView({ frame: { id: FRAME, query: {} } });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const clock = { now: NOW };
  const compiler = new ViewCompiler(
    CLICKHOUSE_COMPILER_DRIVER,
    (table) => (table === physical ? current.node : undefined),
    { now: () => clock.now },
  );
  return { store, instance, compiler, current, rollups, clock };
}

/** `sql` as an instance statement: a template without slots whose body is the parsed select. */
function statement(sql: string): InstanceStatement {
  const template = q.template(
    'select',
    {},
    () => clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode,
  );
  return new InstanceStatement(template.bind({}));
}

/**
 * An instance statement that selects every column of `sql`, which reads the
 * context of statement level 1 (`DBQueryContext.levels`).
 */
function nestedStatement(sql: string): InstanceStatement {
  const template = q.template('select', {}, (_slots, tq) => {
    const inner = clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode;
    const { items, from, group_by } = inner.body;
    return tq.select({
      items: [tq.selectStar()],
      from: tq.select({ items, from, group_by, context: { level: 1 } }),
      context: { level: 0 },
    });
  });
  return new InstanceStatement(template.bind({}));
}

/** A context over `[start, end)` with a bucket interval of `bucket` minutes, when given. */
function window(start: number, end: number, bucket?: number): DBQueryContext {
  if (bucket === undefined) {
    return { timerange: { start, end } };
  }
  const interval = { value: bucket, unit: 'minutes' as const };
  return { timerange: { start, end }, resolution: { interval }, interval };
}

/** The uses as rows: the rollup read, or each skipped rollup with its code. */
function usesOf(uses: readonly ResourceUse[]): string[] {
  return uses.map((use) =>
    'rollup' in use
      ? `read ${use.rollup.name.split('.').pop()} edges ${use.rollup.edges}`
      : 'skipped_rollup' in use
        ? `skipped ${use.skipped_rollup.name.split('.').pop()} ${use.skipped_rollup.code}: ${use.skipped_rollup.reason}`
        : `column ${use.stored_column.column}`,
  );
}

/** The compile of `sql` under `context` with its SQL text, bound parameters and uses. */
function compiled(
  { compiler, instance }: Awaited<ReturnType<typeof fixture>>,
  sql: string,
  context: DBQueryContext,
) {
  const result = compiler.compileStatement(instance, statement(sql), context);
  const rendered = renderCompiledQuery(result, clickhouseDialect);
  return {
    sql: rendered.sql,
    parameters: rendered.parameters,
    uses: usesOf(result.resources.uses),
    reads: result.reads,
  };
}

const THRESHOLD = 'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName';

describe('rollup routing', () => {
  it('routes a threshold-like level to the coarsest variant that covers the window', async () => {
    const routed = await fixture();
    const { sql, uses } = compiled(routed, THRESHOLD, window(START, END));
    expect({ sql, uses }).toMatchInlineSnapshot(`
      {
        "sql": "WITH sum(Errors__0) AS Errors, sum(Requests__0) AS Requests, Errors / Requests AS ErrorRate, spans AS (SELECT * FROM noemata.noemata_rollup_red_5m_ca1cf7__9413cd73 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName)",
        "uses": [
          "read noemata_rollup_red_5m_ca1cf7 edges none",
          "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('reads the whole buckets and the raw rows of each edge of a window as a union, and binds the covered bounds', async () => {
    const routed = await fixture();
    const cases = {
      start: window(START + 17_000, END),
      end: window(START, END - 23_000),
      both: window(START + 17_000, END - 23_000),
    };
    const results = Object.fromEntries(
      Object.entries(cases).map(([name, context]) => {
        const { sql, parameters, uses, reads } = compiled(routed, THRESHOLD, context);
        return [
          name,
          {
            union: sql.includes('UNION ALL'),
            covered: Object.fromEntries(
              Object.entries(parameters ?? {}).filter(([key]) => key.startsWith('_rollup_covered')),
            ),
            uses,
            prepared: reads !== null,
          },
        ];
      }),
    );
    expect(results).toMatchInlineSnapshot(`
      {
        "both": {
          "covered": {
            "_rollup_covered_end": 1767232500000,
            "_rollup_covered_start": 1767225900000,
          },
          "prepared": true,
          "union": true,
          "uses": [
            "read noemata_rollup_red_5m_ca1cf7 edges both",
            "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
          ],
        },
        "end": {
          "covered": {
            "_rollup_covered_end": 1767232500000,
          },
          "prepared": true,
          "union": true,
          "uses": [
            "read noemata_rollup_red_5m_ca1cf7 edges end",
            "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
          ],
        },
        "start": {
          "covered": {
            "_rollup_covered_start": 1767225900000,
          },
          "prepared": true,
          "union": true,
          "uses": [
            "read noemata_rollup_red_5m_ca1cf7 edges start",
            "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
          ],
        },
      }
    `);
    expect(compiled(routed, THRESHOLD, cases.both).sql).toMatchInlineSnapshot(
      `"WITH sum(Errors__0) AS Errors, sum(Requests__0) AS Requests, Errors / Requests AS ErrorRate, spans AS (SELECT * FROM (SELECT ServiceName, _bucket, Errors__0, Requests__0 FROM noemata.noemata_rollup_red_5m_ca1cf7__9413cd73 WHERE _bucket >= fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) UNION ALL SELECT __nm_rollup_0 AS ServiceName, __nm_rollup_1 AS _bucket, __nm_rollup_2 AS Errors__0, __nm_rollup_3 AS Requests__0 FROM (SELECT ResourceAttributes['service.name'] AS __nm_rollup_0, toStartOfInterval(Timestamp, INTERVAL 5 MINUTE, 'UTC') AS __nm_rollup_1, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS __nm_rollup_2, sumSimpleState(toUInt64(1)) AS __nm_rollup_3 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) OR Timestamp >= fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64}) GROUP BY __nm_rollup_0, __nm_rollup_1))) SELECT * FROM (SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName)"`,
    );
    routed.store.dispose();
  });

  it('reports why the level reads none of the rollups of a declaration', async () => {
    const routed = await fixture();
    const reasons = Object.fromEntries(
      Object.entries({
        inline_expression:
          'SELECT ServiceName, Requests, row_number() OVER () AS n FROM spans GROUP BY ServiceName',
        output_name_call: 'SELECT ServiceName, count() FROM spans GROUP BY ServiceName',
        subquery:
          "SELECT ServiceName, Requests FROM spans WHERE ServiceName IN (SELECT 'api') GROUP BY ServiceName",
        ungrouped: 'SELECT ServiceName FROM spans',
        dimension: 'SELECT Route, Requests FROM spans GROUP BY Route',
        timestamp: 'SELECT ServiceName, Requests FROM ended GROUP BY ServiceName',
        measure: 'SELECT ServiceName, ExactLatency FROM spans GROUP BY ServiceName',
        rollup_filter: 'SELECT ServiceName, Requests FROM routed GROUP BY ServiceName',
        output_name: 'SELECT ServiceName AS _bucket, Requests FROM spans GROUP BY ServiceName',
        grouping_keys:
          'SELECT ServiceName, ServiceLower, Requests FROM spans GROUP BY GROUPING SETS ((ServiceName), (ServiceLower))',
      }).map(([code, sql]) => [code, compiled(routed, sql, window(START, END)).uses]),
    );
    expect(reasons).toMatchInlineSnapshot(`
      {
        "dimension": [
          "skipped noemata_rollup_red_1m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#red stores no dimension Route",
          "skipped noemata_rollup_red_5m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#red stores no dimension Route",
        ],
        "grouping_keys": [
          "skipped noemata_rollup_red_1m_ca1cf7 grouping_keys: the grouping keys ServiceName and ServiceLower read a common name, which ClickHouse fills differently from a rollup column in a set without one of them",
          "skipped noemata_rollup_red_5m_ca1cf7 grouping_keys: the grouping keys ServiceName and ServiceLower read a common name, which ClickHouse fills differently from a rollup column in a set without one of them",
        ],
        "inline_expression": [
          "skipped noemata_rollup_red_1m_ca1cf7 inline_expression: \`row_number() OVER ()\` evaluates a window function.",
          "skipped noemata_rollup_red_5m_ca1cf7 inline_expression: \`row_number() OVER ()\` evaluates a window function.",
        ],
        "measure": [
          "skipped noemata_rollup_red_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#red stores no measure ExactLatency",
          "skipped noemata_rollup_red_5m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#red stores no measure ExactLatency",
        ],
        "output_name": [
          "skipped noemata_rollup_red_1m_ca1cf7 output_name: the output column _bucket has the name of a column the read of @frames/views/spans/acceleration.resources.json#red reads",
          "skipped noemata_rollup_red_5m_ca1cf7 output_name: the output column _bucket has the name of a column the read of @frames/views/spans/acceleration.resources.json#red reads",
        ],
        "output_name_call": [
          "skipped noemata_rollup_red_1m_ca1cf7 output_name: a select item without an alias reads \`count()\`, and reading the call from @frames/views/spans/acceleration.resources.json#red would change the item's output column name",
          "skipped noemata_rollup_red_5m_ca1cf7 output_name: a select item without an alias reads \`count()\`, and reading the call from @frames/views/spans/acceleration.resources.json#red would change the item's output column name",
        ],
        "rollup_filter": [
          "skipped noemata_rollup_red_1m_ca1cf7 rollup_filter: the level filters by Route = '/checkout': @frames/views/spans/acceleration.resources.json#red stores no dimension Route",
          "skipped noemata_rollup_red_5m_ca1cf7 rollup_filter: the level filters by Route = '/checkout': @frames/views/spans/acceleration.resources.json#red stores no dimension Route",
        ],
        "subquery": [
          "skipped noemata_rollup_red_1m_ca1cf7 inline_expression: \`ServiceName IN (SELECT 'api')\` holds a subquery.",
          "skipped noemata_rollup_red_5m_ca1cf7 inline_expression: \`ServiceName IN (SELECT 'api')\` holds a subquery.",
        ],
        "timestamp": [
          "skipped noemata_rollup_red_1m_ca1cf7 timestamp: the view table's timestamp is not the timestamp @frames/views/spans/acceleration.resources.json#red buckets by",
          "skipped noemata_rollup_red_5m_ca1cf7 timestamp: the view table's timestamp is not the timestamp @frames/views/spans/acceleration.resources.json#red buckets by",
        ],
        "ungrouped": [
          "skipped noemata_rollup_red_1m_ca1cf7 ungrouped: the level reads rows without grouping or aggregating them",
          "skipped noemata_rollup_red_5m_ca1cf7 ungrouped: the level reads rows without grouping or aggregating them",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('routes a level whose table adds a conjunct over a dimension, and refuses one whose rollup keeps rows by a conjunct the level lacks', async () => {
    const routed = await fixture();
    const api = compiled(
      routed,
      'SELECT ServiceName, Requests FROM api GROUP BY ServiceName',
      window(START, END),
    );
    const filtered = await fixture(FILTERED);
    expect({
      api: { sql: api.sql, uses: api.uses },
      unfiltered: compiled(
        filtered,
        'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName',
        window(START, END),
      ).uses,
      filtered: compiled(
        filtered,
        "SELECT ServiceName, Requests FROM spans WHERE StatusCode = 'Error' GROUP BY ServiceName",
        window(START, END),
      ).uses,
      errors: compiled(
        filtered,
        'SELECT ServiceName, Requests FROM errors GROUP BY ServiceName',
        window(START, END),
      ).sql,
    }).toMatchInlineSnapshot(`
      {
        "api": {
          "sql": "WITH sum(Requests__0) AS Requests, api AS (SELECT * FROM noemata.noemata_rollup_red_5m_ca1cf7__9413cd73 WHERE ServiceName = 'api' AND (_bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64}))) SELECT * FROM (SELECT ServiceName, Requests FROM api GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_5m_ca1cf7 edges none",
            "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
          ],
        },
        "errors": "WITH sum(Requests__0) AS Requests, errors AS (SELECT * FROM noemata.noemata_rollup_errors_1m_ca1cf7__43b3c5de WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, Requests FROM errors GROUP BY ServiceName)",
        "filtered": [
          "read noemata_rollup_errors_1m_ca1cf7 edges none",
        ],
        "unfiltered": [
          "skipped noemata_rollup_errors_1m_ca1cf7 rollup_filter: @frames/views/spans/acceleration.resources.json#errors keeps the rows where StatusCode = 'Error'; the level does not filter by that condition",
        ],
      }
    `);
    routed.store.dispose();
    filtered.store.dispose();
  });

  it('keeps the groups a folding level narrows its scan to, and refuses a rollup that keeps fewer rows than the level reads', async () => {
    const narrowed = await fixture(NARROWED);
    const read = (sql: string) => {
      const result = compiled(narrowed, sql, window(START, END));
      return {
        from: /FROM (\S+rollup\S+)/.exec(result.sql)?.[1] ?? 'raw',
        where: /rollup\S+ WHERE (.*?)\)/.exec(result.sql)?.[1],
        uses: result.uses,
      };
    };
    expect({
      narrowed: read('SELECT ServiceName, ErrorTime FROM spans GROUP BY ServiceName'),
      filtered: read(
        "SELECT ServiceName, ErrorTime FROM spans WHERE ServiceName != '' GROUP BY ServiceName",
      ),
      counted: read('SELECT ServiceName, Requests FROM spans GROUP BY ServiceName'),
    }).toMatchInlineSnapshot(`
      {
        "counted": {
          "from": "noemata.noemata_rollup_every_1m_ca1cf7__5d25d745",
          "uses": [
            "skipped noemata_rollup_timed_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#timed stores no measure Requests",
            "read noemata_rollup_every_1m_ca1cf7 edges none",
          ],
          "where": "_bucket >= fromUnixTimestamp64Milli({_window_start:Int64}",
        },
        "filtered": {
          "from": "noemata.noemata_rollup_every_1m_ca1cf7__5d25d745",
          "uses": [
            "read noemata_rollup_every_1m_ca1cf7 edges none",
            "skipped noemata_rollup_timed_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_every_1m_ca1cf7 answers the level at a grain of 1 minute",
          ],
          "where": "__nm_filter_8aca8ab2 AND (_bucket >= fromUnixTimestamp64Milli({_window_start:Int64}",
        },
        "narrowed": {
          "from": "noemata.noemata_rollup_every_1m_ca1cf7__5d25d745",
          "uses": [
            "read noemata_rollup_every_1m_ca1cf7 edges none",
            "skipped noemata_rollup_timed_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_every_1m_ca1cf7 answers the level at a grain of 1 minute",
          ],
          "where": "__nm_filter_8aca8ab2 AND (_bucket >= fromUnixTimestamp64Milli({_window_start:Int64}",
        },
      }
    `);
    narrowed.store.dispose();
  });

  it('interns no node per compile of a level whose page filter reads a derived scalar', async () => {
    const whole = await fixture(WHOLE_MAP);
    const query = clickhouseDialect.parseOrThrow(
      q.uncached,
      "SELECT ServiceLower, Requests FROM spans WHERE ServiceName != '' GROUP BY ServiceLower",
    );
    const context = {
      ...window(START + 17_000, END),
      filters: [{ expression: "ServiceName = 'api'" }],
    };
    const table = whole.instance.view.cached.layer;
    const first = whole.compiler.compile(whole.instance, query, context);
    const after = table.size;
    for (let index = 0; index < 1_000; index++) {
      whole.compiler.compile(whole.instance, query, context);
    }
    expect({
      uses: usesOf(first.resources.uses),
      // The conjuncts applied to the target read the body of `ServiceName`.
      expanded: renderCompiledQuery(first, clickhouseDialect).sql.includes(
        "ResourceAttributes['service.name'] = {_filter_0_0:String}",
      ),
      growth: table.size - after,
    }).toEqual({
      uses: ['read noemata_rollup_attributes_1m_ca1cf7 edges start'],
      expanded: true,
      growth: 0,
    });
    whole.store.dispose();
  });

  it('narrows a folding level by a dimension that computes the condition of its measure', async () => {
    const routed = await fixture(COMPUTED_FILTER);
    const { sql, uses } = compiled(
      routed,
      'SELECT ServiceName, ErrorTime FROM spans GROUP BY ServiceName',
      window(START, END),
    );
    expect({
      where: /rollup\S+ WHERE (.*?) AND \(_bucket/.exec(sql)?.[1],
      uses,
    }).toMatchInlineSnapshot(`
      {
        "uses": [
          "read noemata_rollup_errors_1m_ca1cf7 edges none",
        ],
        "where": "IsError",
      }
    `);
    routed.store.dispose();
  });

  it('reads a table that adds a measure filter condition or defines a dimension under its own scalar', async () => {
    const computed = await fixture(COMPUTED_FILTER);
    const narrowed = await fixture(NARROWED);
    const read = (routed: Awaited<ReturnType<typeof fixture>>, sql: string) => {
      const result = compiled(routed, sql, window(START, END));
      return {
        where: /rollup\S+ WHERE (.*?) AND \(_bucket/.exec(result.sql)?.[1],
        uses: result.uses,
      };
    };
    expect({
      computed: read(computed, 'SELECT ServiceName, Requests FROM errors GROUP BY ServiceName'),
      filterColumn: read(narrowed, 'SELECT ServiceName, Requests FROM errors GROUP BY ServiceName'),
      definedAgain: read(computed, 'SELECT IsError, Requests FROM flagged GROUP BY IsError'),
    }).toMatchInlineSnapshot(`
      {
        "computed": {
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
          "where": "IsError",
        },
        "definedAgain": {
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
          "where": undefined,
        },
        "filterColumn": {
          "uses": [
            "skipped noemata_rollup_timed_1m_ca1cf7 rollup_filter: the level filters by StatusCode = 'Error': @frames/views/spans/acceleration.resources.json#timed stores no dimension StatusCode",
            "read noemata_rollup_every_1m_ca1cf7 edges none",
          ],
          "where": "__nm_filter_8aca8ab2",
        },
      }
    `);
    computed.store.dispose();
    narrowed.store.dispose();
  });

  it('reads the series identity that a rate reads in both arms of a union, when the select reads none of it', async () => {
    const series = await fixture(SERIES, 'otel_metrics_sum');
    const { sql, uses } = compiled(
      series,
      'SELECT BytesRate FROM sums',
      window(START + 17_000, END),
    );
    const arms = sql.slice(sql.indexOf('FROM (SELECT ') + 'FROM ('.length).split(' UNION ALL ');
    expect({
      uses,
      stored: /^SELECT (.*?) FROM/.exec(arms[0]!)?.[1],
      raw: /^SELECT (.*?) FROM/.exec(arms[1]!)?.[1],
    }).toMatchInlineSnapshot(`
      {
        "raw": "__nm_rollup_0 AS _bucket, __nm_rollup_1 AS Bytes__first, __nm_rollup_2 AS Bytes__last, __nm_rollup_3 AS Bytes__rate_sum, __nm_rollup_4 AS MetricName, __nm_rollup_5 AS ServiceName",
        "stored": "_bucket, Bytes__first, Bytes__last, Bytes__rate_sum, MetricName, ServiceName",
        "uses": [
          "read noemata_rollup_rates_1m_ca1cf7 edges start",
        ],
      }
    `);
    series.store.dispose();
  });

  it('reads a scalar that the stored dimensions define, in a group, a filter and a page filter', async () => {
    const whole = await fixture(WHOLE_MAP);
    const read = (sql: string, context: DBQueryContext) => {
      const result = compiled(whole, sql, context);
      return { sql: result.sql, uses: result.uses };
    };
    expect({
      grouped: read(
        'SELECT ServiceName, Requests FROM spans GROUP BY ServiceName',
        window(START, END),
      ),
      filtered: read(
        "SELECT ServiceLower, Requests FROM spans WHERE ServiceName != '' GROUP BY ServiceLower",
        window(START, END),
      ),
      paged: read('SELECT StatusCode, Requests FROM spans GROUP BY StatusCode', {
        ...window(START + 17_000, END),
        filters: [{ expression: "ServiceName = 'api'" }],
      }),
      unstored: read('SELECT Route, Requests FROM spans GROUP BY Route', window(START, END)).uses,
    }).toMatchInlineSnapshot(`
      {
        "filtered": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT *, ResourceAttributes['service.name'] AS ServiceName, lower(ResourceAttributes['service.name']) AS ServiceLower FROM noemata.noemata_rollup_attributes_1m_ca1cf7__09fe30ff WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceLower, Requests FROM spans WHERE ServiceName != '' GROUP BY ServiceLower)",
          "uses": [
            "read noemata_rollup_attributes_1m_ca1cf7 edges none",
          ],
        },
        "grouped": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT *, ResourceAttributes['service.name'] AS ServiceName FROM noemata.noemata_rollup_attributes_1m_ca1cf7__09fe30ff WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, Requests FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_attributes_1m_ca1cf7 edges none",
          ],
        },
        "paged": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM (SELECT StatusCode, ResourceAttributes, _bucket, Requests__0 FROM noemata.noemata_rollup_attributes_1m_ca1cf7__09fe30ff WHERE ResourceAttributes['service.name'] = {_filter_0_0:String} AND (_bucket >= fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) UNION ALL SELECT __nm_rollup_0 AS StatusCode, __nm_rollup_1 AS ResourceAttributes, __nm_rollup_2 AS _bucket, __nm_rollup_3 AS Requests__0 FROM (SELECT StatusCode AS __nm_rollup_0, ResourceAttributes AS __nm_rollup_1, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS __nm_rollup_2, sumSimpleState(toUInt64(1)) AS __nm_rollup_3 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) GROUP BY __nm_rollup_0, __nm_rollup_1, __nm_rollup_2) WHERE ResourceAttributes['service.name'] = {_filter_0_0:String})) SELECT * FROM (SELECT StatusCode, Requests FROM spans GROUP BY StatusCode)",
          "uses": [
            "read noemata_rollup_attributes_1m_ca1cf7 edges start",
          ],
        },
        "unstored": [
          "skipped noemata_rollup_attributes_1m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#attributes stores no dimension Route",
        ],
      }
    `);
    whole.store.dispose();
  });

  it('refuses an installed rollup of another definition and one that does not cover the window', async () => {
    const routed = await fixture();
    const [first, second] = routed.rollups;
    routed.current.node = discovery([
      { ...first!, hash: 'deadbeef' },
      { ...second!, covered: { fromMs: START + 30 * MINUTE, toMs: NOW } },
    ]);
    expect(compiled(routed, THRESHOLD, window(START, END)).uses).toMatchInlineSnapshot(`
      [
        "skipped noemata_rollup_red_1m_ca1cf7 unreadable: rollup noemata.noemata_rollup_red_1m_ca1cf7 was installed from another definition of @frames/views/spans/acceleration.resources.json#red",
        "skipped noemata_rollup_red_5m_ca1cf7 not_covered: rollup noemata.noemata_rollup_red_5m_ca1cf7__9413cd73 holds 2026-01-01T00:30:00Z to 2026-01-02T00:00:00Z, which does not include the window 2026-01-01T00:00:00Z to 2026-01-01T02:00:00Z",
      ]
    `);
    routed.store.dispose();
  });

  it('prepares one statement per route, serves later occurrences of each without a compile, and compiles again after a discovery', async () => {
    const routed = await fixture();
    const { compiler, instance } = routed;
    const engine = createPreparingMockDBEngine(compiler);
    const threshold = statement(THRESHOLD);
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      const occurrence = (context: DBQueryContext) => {
        const planned = threshold.plan(engine, instance, context, {});
        const counts = accounting.engine.take();
        return {
          compiles: counts.compiles.prepared,
          rollups: counts.rollups,
          id: planned.plan.id,
          covered: planned.plan.holes.flatMap((hole, position) =>
            'lookup' in hole && hole.lookup.name.startsWith('_rollup_covered')
              ? [`${hole.lookup.name}=${String(planned.values[position])}`]
              : [],
          ),
        };
      };
      const aligned = occurrence(window(START, END));
      const steady = occurrence(window(START + 5 * MINUTE, END + 5 * MINUTE));
      const edged = occurrence(window(START + 17_000, END));
      const alignedAgain = occurrence(window(START + 10 * MINUTE, END + 10 * MINUTE));
      const edgedAgain = occurrence(window(START + 5 * MINUTE + 17_000, END + 5 * MINUTE));
      routed.current.node = discovery(routed.rollups);
      const rediscovered = occurrence(window(START, END));
      expect({
        aligned,
        steady,
        edged,
        alignedAgain,
        edgedAgain,
        rediscovered,
        sameStatement: [
          steady.id === aligned.id,
          alignedAgain.id === aligned.id,
          edgedAgain.id === edged.id,
        ],
      }).toMatchInlineSnapshot(`
        {
          "aligned": {
            "compiles": 1,
            "covered": [],
            "id": "e1707a83e9af59c0d03fb834a885cfba",
            "rollups": {
              "definitionKeys": 0,
              "demands": 1,
              "inlinePlans": 0,
              "matches": 1,
              "offers": 1,
            },
          },
          "alignedAgain": {
            "compiles": 0,
            "covered": [],
            "id": "e1707a83e9af59c0d03fb834a885cfba",
            "rollups": {
              "definitionKeys": 0,
              "demands": 0,
              "inlinePlans": 0,
              "matches": 0,
              "offers": 0,
            },
          },
          "edged": {
            "compiles": 1,
            "covered": [
              "_rollup_covered_start=1767225900000",
            ],
            "id": "dddc0dfb66fc6b61c49a8cbf84d7e421",
            "rollups": {
              "definitionKeys": 0,
              "demands": 1,
              "inlinePlans": 0,
              "matches": 1,
              "offers": 0,
            },
          },
          "edgedAgain": {
            "compiles": 0,
            "covered": [
              "_rollup_covered_start=1767226200000",
            ],
            "id": "dddc0dfb66fc6b61c49a8cbf84d7e421",
            "rollups": {
              "definitionKeys": 0,
              "demands": 0,
              "inlinePlans": 0,
              "matches": 0,
              "offers": 0,
            },
          },
          "rediscovered": {
            "compiles": 1,
            "covered": [],
            "id": "e1707a83e9af59c0d03fb834a885cfba",
            "rollups": {
              "definitionKeys": 0,
              "demands": 1,
              "inlinePlans": 0,
              "matches": 1,
              "offers": 0,
            },
          },
          "sameStatement": [
            true,
            true,
            true,
          ],
          "steady": {
            "compiles": 0,
            "covered": [],
            "id": "e1707a83e9af59c0d03fb834a885cfba",
            "rollups": {
              "definitionKeys": 0,
              "demands": 0,
              "inlinePlans": 0,
              "matches": 0,
              "offers": 0,
            },
          },
        }
      `);
    } finally {
      disableNodeAccounting();
    }
    routed.store.dispose();
  });

  it('gives each instance statement that shares a prepared shape the covered bounds of its own occurrence', async () => {
    const routed = await fixture();
    const engine = createPreparingMockDBEngine(routed.compiler);
    const first = statement(THRESHOLD);
    const second = statement(THRESHOLD);
    const covered = (planned: ReturnType<InstanceStatement['plan']>) =>
      planned.plan.holes.flatMap((hole, position) =>
        'lookup' in hole && hole.lookup.name === '_rollup_covered_start'
          ? [planned.values[position]]
          : [],
      );
    const at = (minutes: number) => window(START + minutes * MINUTE + 17_000, END);
    const occurrences = [0, 5, 10, 15].map((minutes, index) => {
      const planned = (index % 2 === 0 ? first : second).plan(
        engine,
        routed.instance,
        at(minutes),
        {},
      );
      return { shape: (planned.plan as PreparedStatement).shape, covered: covered(planned) };
    });
    expect({
      shared: occurrences.every(({ shape }) => shape === occurrences[0]!.shape),
      covered: occurrences.map((occurrence) => occurrence.covered),
    }).toEqual({
      shared: true,
      covered: [0, 5, 10, 15].map((minutes) => [START + (minutes + 5) * MINUTE]),
    });
    routed.store.dispose();
  });

  it("checks the route of a nested level with a window of its own against each occurrence's window", async () => {
    const routed = await fixture();
    const engine = createPreparingMockDBEngine(routed.compiler);
    const nested = nestedStatement(THRESHOLD);
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      /** An occurrence whose nested level reads `[start, end)` and whose root reads a wider window. */
      const occurrence = (start: number, end: number) => {
        const root = window(START - 60 * MINUTE, END + 60 * MINUTE);
        const planned = nested.plan(
          engine,
          routed.instance,
          { ...root, levels: [root, window(start, end)] },
          {},
        );
        const byName = Object.fromEntries(
          planned.plan.holes.flatMap((hole, position) =>
            'lookup' in hole ? [[hole.lookup.name, planned.values[position]]] : [],
          ),
        );
        return {
          compiles: accounting.engine.take().compiles.prepared,
          window: [byName._window_start_1, byName._window_end_1],
          covered: byName._rollup_covered_start,
        };
      };
      expect([
        occurrence(START, END),
        occurrence(START + 5 * MINUTE, END + 5 * MINUTE),
        occurrence(START + 17_000, END),
        occurrence(START + 5 * MINUTE + 17_000, END + 5 * MINUTE),
      ]).toEqual([
        { compiles: 1, window: [START, END], covered: undefined },
        { compiles: 0, window: [START + 5 * MINUTE, END + 5 * MINUTE], covered: undefined },
        // The start edge reads raw rows, which another route answers.
        { compiles: 1, window: [START + 17_000, END], covered: START + 5 * MINUTE },
        {
          compiles: 0,
          window: [START + 5 * MINUTE + 17_000, END + 5 * MINUTE],
          covered: START + 10 * MINUTE,
        },
      ]);
    } finally {
      disableNodeAccounting();
    }
    routed.store.dispose();
  });

  it('reads raw rows while no variant covers the window, and routes once one does', async () => {
    const routed = await fixture();
    routed.current.node = discovery(
      routed.rollups.map((rollup) => ({
        ...rollup,
        covered: { fromMs: START, toMs: START + 60 * MINUTE },
      })),
    );
    const before = compiled(routed, THRESHOLD, window(START, END));
    routed.clock.now = NOW;
    routed.current.node = discovery(routed.rollups);
    const after = compiled(routed, THRESHOLD, window(START, END));
    expect({
      before: { raw: !before.sql.includes('noemata_rollup'), uses: before.uses },
      after: after.uses,
    }).toMatchInlineSnapshot(`
      {
        "after": [
          "read noemata_rollup_red_5m_ca1cf7 edges none",
          "skipped noemata_rollup_red_1m_ca1cf7 coarser: rollup noemata.noemata_rollup_red_5m_ca1cf7 answers the level at a grain of 5 minutes",
        ],
        "before": {
          "raw": true,
          "uses": [
            "skipped noemata_rollup_red_1m_ca1cf7 not_covered: rollup noemata.noemata_rollup_red_1m_ca1cf7__75912b1b holds 2026-01-01T00:00:00Z to 2026-01-01T01:00:00Z, which does not include the window 2026-01-01T00:00:00Z to 2026-01-01T02:00:00Z",
            "skipped noemata_rollup_red_5m_ca1cf7 not_covered: rollup noemata.noemata_rollup_red_5m_ca1cf7__9413cd73 holds 2026-01-01T00:00:00Z to 2026-01-01T01:00:00Z, which does not include the window 2026-01-01T00:00:00Z to 2026-01-01T02:00:00Z",
          ],
        },
      }
    `);
    routed.store.dispose();
  });
});

/** Twenty declarations that store no `ServiceName`, and the one of {@link ROLLUPS} that does. */
const CROWDED = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      ...Object.fromEntries(
        Array.from({ length: 20 }, (_, index) => [
          `status_${index}`,
          {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['StatusCode'],
              measures: ['Requests'],
              variants: { '1m': { grain: `${index + 1}m` } },
            },
          },
        ]),
      ),
      ...ROLLUPS.resources,
    },
  } satisfies ResourcesFileDefinition,
};

/** A table whose scalars name a condition and the aggregates of every stored state kind. */
const INLINE_SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            IsError: "StatusCode = 'Error'",
            Requests: 'count()',
            Errors: "countIf(StatusCode = 'Error')",
            Latency: 'quantile(0.95)(Duration)',
            Sessions: "uniq(SpanAttributes['session.id'])",
            MeanDuration: 'avg(Duration)',
            ErrorDuration: "sumIf(Duration, StatusCode = 'Error')",
          },
        },
      },
      flagged: { table: { from: 'spans', with: { Flag: "StatusCode = 'Error'" } } },
    },
  },
};

/** A rollup of every stored state kind, which keeps every row. */
const INLINE = {
  '@frames/views/spans.frame.json': INLINE_SPANS,
  '@frames/views/spans/acceleration.resources.json': {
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
  } satisfies ResourcesFileDefinition,
};

/** A rollup of the error time that keeps the rows of errors alone. */
const INLINE_WHERE = {
  '@frames/views/spans.frame.json': INLINE_SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      errors: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName'],
          measures: ['ErrorDuration'],
          where: "StatusCode = 'Error'",
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A table of delta counter samples and a rollup of the counter and of the largest sample. */
const INLINE_SERIES = {
  '@frames/views/spans.frame.json': {
    view: {
      tables: {
        sums: {
          timeseries: {
            from: 'otel_metrics_sum',
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'MetricName'],
            with: {
              Bytes: {
                counter: { value: 'Value', where: "MetricName = 'bytes'", temporality: 'delta' },
              },
              Largest: 'max(Value)',
            },
          },
        },
      },
    },
  } satisfies FrameDefinition,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      sums: {
        enabled: true,
        rollup: {
          from: 'sums',
          dimensions: ['ServiceName', 'MetricName'],
          measures: ['Bytes', 'Largest'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A threshold level that writes one call ten times, in its items, `HAVING` and `ORDER BY`. */
const REPEATED = `SELECT ServiceName,
  countIf(IsError) AS e0, countIf(IsError) + 1 AS e1, countIf(IsError) + 2 AS e2,
  countIf(IsError) + 3 AS e3, countIf(IsError) + 4 AS e4, countIf(IsError) + 5 AS e5,
  countIf(IsError) + 6 AS e6, countIf(IsError) + 7 AS e7, countIf(IsError) > 0 AS firing
FROM spans GROUP BY ServiceName HAVING countIf(IsError) >= 1 ORDER BY e0 DESC`;

/** A threshold level that writes four distinct calls. */
const DISTINCT_CALLS = `SELECT ServiceName, count() AS requests,
  countIf(StatusCode = 'Error') / count() AS rate, quantile(0.95)(Duration) AS p95,
  avg(Duration) AS mean
FROM spans GROUP BY ServiceName HAVING rate > 0.1 ORDER BY p95 DESC`;

/** A threshold level that reads its aggregates by name. */
const NAMED_CALLS = `SELECT ServiceName, Errors / Requests AS rate
FROM spans GROUP BY ServiceName HAVING rate > 0.1 ORDER BY rate DESC`;

/** A threshold level that writes three distinct calls. */
const THREE_CALLS = `SELECT ServiceName, countIf(StatusCode = 'Error') / count() AS rate,
  quantile(0.95)(Duration) AS p95
FROM spans GROUP BY ServiceName HAVING rate > 0.1 ORDER BY p95 DESC`;

/** A rollup of the unconditional states of every kind, by service and status. */
const INLINE_BY_STATUS = {
  '@frames/views/spans.frame.json': INLINE_SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      by_status: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', 'StatusCode'],
          measures: [
            'Requests',
            'Latency',
            'Sessions',
            'MeanDuration',
            { as: { Total: 'sum(Duration)' } },
          ],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** A table with a scalar over a Map subscript that a `column` resource stores, and a rollup of a count over the scalar. */
const STORED_COLUMN = {
  '@frames/views/spans.frame.json': {
    view: {
      tables: {
        spans: {
          table: {
            from: 'otel_traces',
            timestamp: 'Timestamp',
            with: {
              ServiceName: "ResourceAttributes['service.name']",
              IsHealth: "SpanAttributes['http.route'] = '/health'",
              OnHost: "ResourceAttributes['host.name'] = {HostName:String}",
              Requests: 'count()',
              HealthChecks: 'countIf(IsHealth)',
            },
          },
        },
      },
    },
  } satisfies FrameDefinition,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      route: {
        enabled: true,
        column: { table: 'spans', expression: "SpanAttributes['http.route']" },
      },
      health: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName'],
          measures: ['Requests', 'HealthChecks'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

const ROUTE_EXPRESSION = clickhouseDialect.parseExpressionOrThrow(
  q.uncached,
  "SpanAttributes['http.route']",
);

/** The installed column of the `route` resource of {@link STORED_COLUMN}. */
const ROUTE_COLUMN: InstalledColumn = {
  name: '__nm_route',
  expression: ROUTE_EXPRESSION,
  type: 'LowCardinality(String)',
  exact: true,
  substitutable: true,
  scoped: null,
  retired: false,
  owner: {
    declaration: '@frames/views/spans/acceleration.resources.json#route',
    frame_id: FRAME,
    expression: ROUTE_EXPRESSION,
  },
  materialized: true,
};

/** A rollup whose dimensions store expressions, which keeps the spans with a route. */
const ROW_EXPRESSIONS = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      slow: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', { as: { Slow: 'Duration >= 1000' } }],
          measures: ['Requests'],
          where: "Route != ''",
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** Each level of `cases` compiled over `routed` in `context`, with its SQL when it reads a rollup. */
function compiledCases(
  routed: Awaited<ReturnType<typeof fixture>>,
  cases: Record<string, string>,
  context: DBQueryContext,
) {
  return Object.fromEntries(
    Object.entries(cases).map(([name, sql]) => {
      const { sql: text, uses } = compiled(routed, sql, context);
      return [name, uses.some((use) => use.startsWith('read')) ? { sql: text, uses } : uses];
    }),
  );
}

/** A rollup by service and status that keeps the rows of errors, its `where` written by the scalar's name. */
const WHERE_BY_NAME = {
  '@frames/views/spans.frame.json': INLINE_SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      errors: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', 'StatusCode'],
          measures: ['Requests'],
          where: 'IsError',
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/**
 * A rollup of a delta counter's rate whose dimensions under `as` store a
 * condition on a descriptive field of the series and one on the sample value.
 */
const SERIES_EXPRESSIONS = {
  '@frames/views/spans.frame.json': {
    view: {
      tables: {
        sums: {
          timeseries: {
            from: 'otel_metrics_sum',
            timestamp: 'TimeUnix',
            identity: ['ServiceName', 'MetricName'],
            descriptive: ['ResourceAttributes'],
            with: {
              Bytes: {
                counter: {
                  value: 'Value',
                  where: "MetricName = 'bytes'",
                  temporality: 'delta',
                  nullable: false,
                },
              },
              BytesRate: { rate: { of: 'Bytes' } },
            },
          },
        },
      },
    },
  } satisfies FrameDefinition,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      rates: {
        enabled: true,
        rollup: {
          from: 'sums',
          dimensions: [
            'ServiceName',
            'MetricName',
            { as: { OnHostA: "ResourceAttributes['host.name'] = 'a'", Big: 'Value > 100' } },
          ],
          measures: ['BytesRate'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

/** {@link ROW_EXPRESSIONS} with a dimension named like a binding above every level's table. */
const BOUND_NAME = {
  '@frames/views/spans.frame.json': SPANS,
  '@frames/views/spans/acceleration.resources.json': {
    resources: {
      bound: {
        enabled: true,
        rollup: {
          from: 'spans',
          dimensions: ['ServiceName', { as: { _cluster_name: 'Duration >= 1000' } }],
          measures: ['Requests'],
          variants: { '1m': { grain: '1m' } },
        },
      },
    },
  } satisfies ResourcesFileDefinition,
};

describe('row expression routing', () => {
  it('refuses a replaced expression that an alias, a binding or a select item without an alias would misread, and one that splits a series', async () => {
    const routed = await fixture(ROW_EXPRESSIONS);
    const series = await fixture(SERIES_EXPRESSIONS, 'otel_metrics_sum');
    const bound = await fixture(BOUND_NAME);
    const cases: Record<string, [Awaited<ReturnType<typeof fixture>>, string]> = {
      aliasOfTheName: [
        routed,
        "SELECT ServiceName, Requests, 1 AS Slow FROM spans WHERE Duration >= 1000 AND Route != '' GROUP BY ServiceName",
      ],
      unaliasedItem: [
        routed,
        "SELECT ServiceName, Duration >= 1000, Requests FROM spans WHERE Route != '' GROUP BY ServiceName, Duration >= 1000",
      ],
      // The conjunct reads an output alias, so it is not keyed.
      readsAnAlias: [
        routed,
        "SELECT ServiceName, Requests, 0 AS Duration FROM spans WHERE Duration >= 1000 AND Route != '' GROUP BY ServiceName",
      ],
      bindingOfTheName: [
        bound,
        'SELECT ServiceName, Requests FROM spans WHERE Duration >= 1000 GROUP BY ServiceName',
      ],
      constantWithinSeries: [
        series,
        "SELECT ServiceName, BytesRate FROM sums WHERE ResourceAttributes['host.name'] = 'a' GROUP BY ServiceName",
      ],
      splitsSeries: [
        series,
        'SELECT ServiceName, BytesRate FROM sums WHERE Value > 100 GROUP BY ServiceName',
      ],
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, [compiling, sql]]) => {
          const { sql: text, uses } = compiled(compiling, sql, window(START, END));
          return [name, uses.some((use) => use.startsWith('read')) ? { sql: text, uses } : uses];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "aliasOfTheName": [
          "skipped noemata_rollup_slow_1m_ca1cf7 output_name: the output column Slow has the name of the dimension of @frames/views/spans/acceleration.resources.json#slow that the level reads in place of an expression",
        ],
        "bindingOfTheName": [
          "skipped noemata_rollup_bound_1m_ca1cf7 dimension: the level binds _cluster_name above the view table, so the level cannot read the dimension _cluster_name of @frames/views/spans/acceleration.resources.json#bound by that name",
        ],
        "constantWithinSeries": {
          "sql": "WITH arraySum(arrayMap((rise, seconds) -> if(seconds > 0, rise / seconds, 0.), mapValues(sumMapIf(map(_series_key, arraySum(arrayMap((__exponent, __total) -> if(__exponent < 2047, toFloat64(__total - if(__exponent = toUInt16(if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 2047, if(isNaN(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 2049, if(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3))) > 0, 2047, 2048)), bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047))), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 2047, toInt128(1), if(bitTest(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 63), -toInt128(bitOr(bitAnd(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 4503599627370495), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 0, toUInt64(0), toUInt64(4503599627370496)))), toInt128(bitOr(bitAnd(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 4503599627370495), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 0, toUInt64(0), toUInt64(4503599627370496)))))), toInt128(0))) * pow(2., toInt32(greatest(__exponent, 1)) - 1075), if(__total - if(__exponent = toUInt16(if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 2047, if(isNaN(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 2049, if(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3))) > 0, 2047, 2048)), bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047))), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 2047, toInt128(1), if(bitTest(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 63), -toInt128(bitOr(bitAnd(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 4503599627370495), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 0, toUInt64(0), toUInt64(4503599627370496)))), toInt128(bitOr(bitAnd(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 4503599627370495), if(bitAnd(bitShiftRight(reinterpretAsUInt64(if(isNotNull(Bytes__series_prev_time), 0., assumeNotNull(tupleElement(Bytes__first, 3)))), 52), 2047) = 0, toUInt64(0), toUInt64(4503599627370496)))))), toInt128(0)) = 0, 0., multiIf(__exponent = 2047, toFloat64('inf'), __exponent = 2048, -toFloat64('inf'), toFloat64('nan')))), mapKeys(Bytes__rate_sum), mapValues(Bytes__rate_sum)))), tupleElement(Bytes__last, 1) = 1)), mapValues(sumMapIf(map(_series_key, greatest(0., (tupleElement(Bytes__last, 2) - CASE WHEN Bytes__series_prev_time IS NOT NULL THEN coalesce(Bytes__series_prev_time, tupleElement(Bytes__first, 2)) ELSE tupleElement(Bytes__first, 2) END) / 1e9)), tupleElement(Bytes__last, 1) = 1)))) AS BytesRate, sums AS (SELECT *, cityHash64(ServiceName, MetricName) AS _series_key, maxOrNull(tupleElement(Bytes__last, 2)) OVER (PARTITION BY _series_key ORDER BY _bucket, tupleElement(Bytes__first, 2) ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS Bytes__series_prev_time FROM noemata.noemata_rollup_rates_1m_ca1cf7__381a66c2 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, BytesRate FROM sums WHERE OnHostA GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_rates_1m_ca1cf7 edges none",
          ],
        },
        "readsAnAlias": [
          "skipped noemata_rollup_slow_1m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#slow stores no dimension Duration",
        ],
        "splitsSeries": [
          "skipped noemata_rollup_rates_1m_ca1cf7 measure: BytesRate has a filter that can remove samples within a series; stored sample states cannot preserve its predecessor samples",
        ],
        "unaliasedItem": [
          "skipped noemata_rollup_slow_1m_ca1cf7 output_name: a select item without an alias reads \`Duration >= 1000\`, and reading it as a dimension from @frames/views/spans/acceleration.resources.json#slow would change the item's output column name",
        ],
      }
    `);
    routed.store.dispose();
    series.store.dispose();
    bound.store.dispose();
  });

  it('holds a stored where by a WHERE conjunct of the same definition, in either spelling', async () => {
    const byName = await fixture(WHERE_BY_NAME);
    const byDefinition = await fixture(INLINE_WHERE);
    const cases: Record<string, [Awaited<ReturnType<typeof fixture>>, string]> = {
      // `StatusCode` is a dimension, so the conjunct stays and reads it.
      definitionForName: [
        byName,
        "SELECT ServiceName, Requests FROM spans WHERE StatusCode = 'Error' GROUP BY ServiceName",
      ],
      // `IsError` is no dimension, so the conjunct that every stored row holds is dropped.
      nameForDefinition: [
        byDefinition,
        'SELECT ServiceName, sumIf(Duration, IsError) AS t FROM spans WHERE IsError GROUP BY ServiceName',
      ],
      otherCondition: [
        byName,
        "SELECT ServiceName, Requests FROM spans WHERE StatusCode = 'Ok' GROUP BY ServiceName",
      ],
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, [routed, sql]]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, uses.some((use) => use.startsWith('read')) ? { sql: text, uses } : uses];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "definitionForName": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM noemata.noemata_rollup_errors_1m_ca1cf7__ad710531 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, Requests FROM spans WHERE StatusCode = 'Error' GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
        },
        "nameForDefinition": {
          "sql": "WITH sum(ErrorDuration__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_errors_1m_ca1cf7__055895d7 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS t FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
        },
        "otherCondition": [
          "skipped noemata_rollup_errors_1m_ca1cf7 rollup_filter: @frames/views/spans/acceleration.resources.json#errors keeps the rows where IsError; the level does not filter by that condition",
        ],
      }
    `);
    byName.store.dispose();
    byDefinition.store.dispose();
  });

  it('reads a row expression as the dimension that stores its definition, and drops a conjunct every stored row holds', async () => {
    const routed = await fixture(ROW_EXPRESSIONS);
    const cases = {
      filter:
        "SELECT ServiceName, Requests FROM spans WHERE Duration >= 1000 AND Route != '' GROUP BY ServiceName",
      grouping:
        "SELECT ResourceAttributes['service.name'] AS service, Requests FROM spans WHERE Route != '' GROUP BY ResourceAttributes['service.name'] ORDER BY ResourceAttributes['service.name']",
      groupedAlias:
        "SELECT ResourceAttributes['service.name'] AS service, Requests FROM spans WHERE Route != '' GROUP BY service",
      itemOfTheName:
        "SELECT ResourceAttributes['service.name'] AS ServiceName, Requests FROM spans WHERE Route != '' GROUP BY ResourceAttributes['service.name']",
      inlineCall:
        "SELECT ServiceName, count() AS n FROM spans WHERE Duration >= 1000 AND SpanAttributes['http.route'] != '' GROUP BY ServiceName",
      miss: "SELECT ServiceName, Requests FROM spans WHERE Duration >= 5 AND Route != '' GROUP BY ServiceName",
      unheld: 'SELECT ServiceName, Requests FROM spans WHERE Duration >= 1000 GROUP BY ServiceName',
    };
    expect(compiledCases(routed, cases, window(START, END))).toMatchInlineSnapshot(`
      {
        "filter": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, Requests FROM spans WHERE Slow GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
        "groupedAlias": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName AS service, Requests FROM spans GROUP BY service)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
        "grouping": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName AS service, Requests FROM spans GROUP BY ServiceName ORDER BY ServiceName)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
        "inlineCall": {
          "sql": "WITH sum(Requests__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans WHERE Slow GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
        "itemOfTheName": {
          "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName AS ServiceName, Requests FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
        "miss": [
          "skipped noemata_rollup_slow_1m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#slow stores no dimension Duration",
        ],
        "unheld": [
          "skipped noemata_rollup_slow_1m_ca1cf7 rollup_filter: @frames/views/spans/acceleration.resources.json#slow keeps the rows where Route != ''; the level does not filter by that condition",
        ],
      }
    `);
    const edged = compiled(routed, cases.filter, window(START + 17_000, END - 23_000));
    expect({ sql: edged.sql, uses: edged.uses }).toMatchInlineSnapshot(`
      {
        "sql": "WITH sum(Requests__0) AS Requests, spans AS (SELECT * FROM (SELECT ServiceName, Slow, _bucket, Requests__0 FROM noemata.noemata_rollup_slow_1m_ca1cf7__ec7b552d WHERE _bucket >= fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) UNION ALL SELECT __nm_rollup_0 AS ServiceName, __nm_rollup_1 AS Slow, __nm_rollup_2 AS _bucket, __nm_rollup_3 AS Requests__0 FROM (SELECT ResourceAttributes['service.name'] AS __nm_rollup_0, Duration >= 1000 AS __nm_rollup_1, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS __nm_rollup_2, sumSimpleState(toUInt64(1)) AS __nm_rollup_3 FROM otel_traces WHERE SpanAttributes['http.route'] != '' AND (Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) OR Timestamp >= fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) GROUP BY __nm_rollup_0, __nm_rollup_1, __nm_rollup_2))) SELECT * FROM (SELECT ServiceName, Requests FROM spans WHERE Slow GROUP BY ServiceName)",
        "uses": [
          "read noemata_rollup_slow_1m_ca1cf7 edges both",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('keys only the conjuncts and elements whose names fail, and nothing for a level that matches by its names or that no replaced form answers', async () => {
    const named = await fixture();
    const routed = await fixture(ROW_EXPRESSIONS);
    const cases: Record<string, [Awaited<ReturnType<typeof fixture>>, string]> = {
      names: [named, THRESHOLD],
      storedConjunct: [
        routed,
        "SELECT ServiceName, Requests FROM spans WHERE Route != '' GROUP BY ServiceName",
      ],
      replaced: [
        routed,
        "SELECT ServiceName, Requests FROM spans WHERE Duration >= 1000 AND Route != '' AND ServiceName != 'a' GROUP BY ServiceName",
      ],
      // The conjunct that reads `Duration` is keyed once and misses, so no match runs.
      miss: [
        routed,
        "SELECT ServiceName, Requests FROM spans WHERE Duration >= 5 AND Route != '' GROUP BY ServiceName",
      ],
      // `Duration` is read outside a WHERE conjunct and a GROUP BY element, so nothing is keyed.
      distinctRows: [routed, "SELECT DISTINCT ServiceName, Duration FROM spans WHERE Route != ''"],
      // `Duration` is read inside an aggregate call alone, so `Route != ''` alone is keyed.
      callArgument: [
        routed,
        "SELECT ServiceName, Requests, max(Duration) AS m FROM spans WHERE Route != '' GROUP BY ServiceName",
      ],
    };
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    // Under `none`, preparing a shape skips the `noemata.db.resources` report, whose refusals run their own matches.
    setStatementPolicy({ mode: 'none' });
    try {
      expect(
        Object.fromEntries(
          Object.entries(cases).map(([name, [compiling, sql]]) => {
            statement(sql).plan(
              createPreparingMockDBEngine(compiling.compiler),
              compiling.instance,
              window(START, END),
              {},
            );
            const { rollups } = accounting.engine.take();
            return [name, { definitionKeys: rollups.definitionKeys, matches: rollups.matches }];
          }),
        ),
      ).toMatchInlineSnapshot(`
        {
          "callArgument": {
            "definitionKeys": 1,
            "matches": 2,
          },
          "distinctRows": {
            "definitionKeys": 0,
            "matches": 0,
          },
          "miss": {
            "definitionKeys": 1,
            "matches": 0,
          },
          "names": {
            "definitionKeys": 0,
            "matches": 1,
          },
          "replaced": {
            "definitionKeys": 2,
            "matches": 2,
          },
          "storedConjunct": {
            "definitionKeys": 1,
            "matches": 2,
          },
        }
      `);
    } finally {
      setStatementPolicy();
      disableNodeAccounting();
    }
    named.store.dispose();
    routed.store.dispose();
  });
});

describe('inline aggregate routing', () => {
  it('reads a conditional call over dimensions from the unconditional state, filtering the stored rows', async () => {
    const routed = await fixture(INLINE_BY_STATUS);
    const cases = {
      countIf:
        "SELECT ServiceName, countIf(StatusCode = 'Error') AS n FROM spans GROUP BY ServiceName",
      derived: 'SELECT ServiceName, countIf(IsError) AS n FROM spans GROUP BY ServiceName',
      sumIf: 'SELECT sumIf(Duration, IsError) AS total FROM spans',
      uniqIf:
        "SELECT ServiceName, uniqIf(SpanAttributes['session.id'], IsError) AS u FROM spans GROUP BY ServiceName",
      avgIf:
        "SELECT ServiceName, avgIf(Duration, StatusCode != 'Error') AS mean FROM spans GROUP BY ServiceName",
      quantileIf:
        'SELECT ServiceName, quantileIf(0.95)(Duration, IsError) AS p FROM spans GROUP BY ServiceName',
      undimensioned:
        'SELECT ServiceName, countIf(Duration > 100) AS n FROM spans GROUP BY ServiceName',
      nondeterministic:
        'SELECT ServiceName, countIf(rand() % 2 = 0) AS n FROM spans GROUP BY ServiceName',
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, uses[0]!.startsWith('read') ? { sql: text, uses } : uses];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "avgIf": {
          "sql": "WITH sumIf(MeanDuration__0_sum, StatusCode != 'Error') / sumIf(MeanDuration__0_count, StatusCode != 'Error') AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS mean FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
        "countIf": {
          "sql": "WITH sumIf(Requests__0, StatusCode = 'Error') AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
        "derived": {
          "sql": "WITH sumIf(Requests__0, IsError) AS __nm_inline_0, spans AS (SELECT *, StatusCode = 'Error' AS IsError FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
        "nondeterministic": [
          "skipped noemata_rollup_by_status_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#by_status stores no state that \`countIf(modulo(rand(), 2) = 0)\` reads, and the condition modulo(rand(), 2) = 0 calls rand(), which can return a different value for each row",
        ],
        "quantileIf": {
          "sql": "WITH quantileDDMergeIf(0.01, 0.95)(Latency__0, IsError) AS __nm_inline_0, spans AS (SELECT *, StatusCode = 'Error' AS IsError FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS p FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
        "sumIf": {
          "sql": "WITH sumIf(MeanDuration__0_sum, IsError) AS __nm_inline_0, spans AS (SELECT *, StatusCode = 'Error' AS IsError FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64}) AND IsError) SELECT * FROM (SELECT __nm_inline_0 AS total FROM spans)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
        "undimensioned": [
          "skipped noemata_rollup_by_status_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#by_status stores no state that \`countIf(Duration > 100)\` reads, and its stored rows cannot hold the condition Duration > 100: @frames/views/spans/acceleration.resources.json#by_status stores no dimension Duration",
        ],
        "uniqIf": {
          "sql": "WITH coalesce(uniqCombinedMergeIf(Sessions__0, IsError), 0) AS __nm_inline_0, spans AS (SELECT *, StatusCode = 'Error' AS IsError FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS u FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_by_status_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    const edged = compiled(routed, cases.countIf, window(START + 17_000, END - 23_000));
    expect({ sql: edged.sql, uses: edged.uses }).toMatchInlineSnapshot(`
      {
        "sql": "WITH sumIf(Requests__0, StatusCode = 'Error') AS __nm_inline_0, spans AS (SELECT * FROM (SELECT ServiceName, StatusCode, _bucket, Requests__0 FROM noemata.noemata_rollup_by_status_1m_ca1cf7__603f975c WHERE _bucket >= fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) UNION ALL SELECT __nm_rollup_0 AS ServiceName, __nm_rollup_1 AS StatusCode, __nm_rollup_2 AS _bucket, __nm_rollup_3 AS Requests__0 FROM (SELECT ResourceAttributes['service.name'] AS __nm_rollup_0, StatusCode AS __nm_rollup_1, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS __nm_rollup_2, sumSimpleState(toUInt64(1)) AS __nm_rollup_3 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) OR Timestamp >= fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64}) GROUP BY __nm_rollup_0, __nm_rollup_1, __nm_rollup_2))) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
        "uses": [
          "read noemata_rollup_by_status_1m_ca1cf7 edges both",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('reads a call with a FILTER clause from the state of the call with its condition as an If combinator', async () => {
    const routed = await fixture({
      '@frames/views/spans.frame.json': INLINE_SPANS,
      '@frames/views/spans/acceleration.resources.json': {
        resources: {
          slow: {
            enabled: true,
            rollup: {
              from: 'spans',
              dimensions: ['ServiceName', 'StatusCode'],
              measures: [{ as: { SlowCount: 'countIf(Duration > 100)' } }],
              variants: { '1m': { grain: '1m' } },
            },
          },
        },
      } satisfies ResourcesFileDefinition,
    });
    const cases = {
      stored:
        'SELECT ServiceName, count() FILTER (WHERE Duration > 100) AS n FROM spans GROUP BY ServiceName',
      otherClause:
        'SELECT ServiceName, count() FILTER (WHERE Duration > 200) AS n FROM spans GROUP BY ServiceName',
    };
    expect(compiledCases(routed, cases, window(START, END))).toMatchInlineSnapshot(`
      {
        "otherClause": [
          "skipped noemata_rollup_slow_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#slow stores no state that \`countIf(Duration > 200)\` reads, with or without its condition",
        ],
        "stored": {
          "sql": "WITH sum(SlowCount__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_slow_1m_ca1cf7__3af335ce WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_slow_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('reads a call over a scalar whose body reads a stored column, and refuses one over a placeholder', async () => {
    const routed = await fixture(STORED_COLUMN, 'otel_traces', [ROUTE_COLUMN]);
    const cases = {
      byName: 'SELECT ServiceName, countIf(IsHealth) AS n FROM spans GROUP BY ServiceName',
      byDefinition:
        "SELECT ServiceName, countIf(SpanAttributes['http.route'] = '/health') AS n FROM spans GROUP BY ServiceName",
      // No rollup stores a state whose insert reads a placeholder.
      placeholder: 'SELECT ServiceName, countIf(OnHost) AS n FROM spans GROUP BY ServiceName',
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, { sql: text, uses }];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "byDefinition": {
          "sql": "WITH sum(HealthChecks__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_health_1m_ca1cf7__d5080785 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_health_1m_ca1cf7 edges none",
          ],
        },
        "byName": {
          "sql": "WITH sum(HealthChecks__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_health_1m_ca1cf7__d5080785 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_health_1m_ca1cf7 edges none",
          ],
        },
        "placeholder": {
          "sql": "WITH spans AS (SELECT ResourceAttributes, Timestamp, ResourceAttributes['service.name'] AS ServiceName, ResourceAttributes['host.name'] = {HostName:String} AS OnHost FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, countIf(OnHost) AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "skipped noemata_rollup_health_1m_ca1cf7 measure: \`countIf(OnHost)\` reads OnHost, which the level's view table defines otherwise than @frames/views/spans/acceleration.resources.json#health",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('reads the stored column of an expression that a raw level writes, and the rollup for a routed level', async () => {
    const routed = await fixture(STORED_COLUMN, 'otel_traces', [ROUTE_COLUMN]);
    const cases = {
      routed:
        "SELECT ServiceName, countIf(SpanAttributes['http.route'] = '/health') AS n FROM spans GROUP BY ServiceName",
      // No rollup stores the state of this call, so the level reads the table.
      raw: "SELECT SpanAttributes['http.route'] AS route, countIf(SpanAttributes['http.route'] = '/other') AS n FROM spans WHERE SpanAttributes['http.route'] != '' GROUP BY route",
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, { sql: text, uses }];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "raw": {
          "sql": "WITH spans AS (SELECT *, __nm_route AS __nm_route FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT __nm_route AS route, countIf(__nm_route = '/other') AS n FROM spans WHERE __nm_route != '' GROUP BY route)",
          "uses": [
            "skipped noemata_rollup_health_1m_ca1cf7 dimension: @frames/views/spans/acceleration.resources.json#health stores no dimension SpanAttributes",
            "column __nm_route",
          ],
        },
        "routed": {
          "sql": "WITH sum(HealthChecks__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_health_1m_ca1cf7__d5080785 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_health_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('reads each call the rollup stores the states of, under the name of an aggregate scalar of the read', async () => {
    const routed = await fixture(INLINE);
    const cases = {
      plain: 'SELECT ServiceName, count() AS n FROM spans GROUP BY ServiceName',
      conditional:
        "SELECT ServiceName, countIf(StatusCode = 'Error') AS n FROM spans GROUP BY ServiceName",
      byName: 'SELECT ServiceName, countIf(IsError) AS n FROM spans GROUP BY ServiceName',
      parametric:
        'SELECT ServiceName, quantile(0.95)(Duration) AS p FROM spans GROUP BY ServiceName',
      mean: 'SELECT avg(Duration) AS mean FROM spans',
      distinct:
        "SELECT ServiceName, uniq(SpanAttributes['session.id']) AS u FROM spans GROUP BY ServiceName",
      outputAlias:
        'SELECT ServiceName, count() AS n FROM spans GROUP BY ServiceName HAVING n > 1 ORDER BY n DESC',
      twoCalls: DISTINCT_CALLS,
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, { sql: text, uses }];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "byName": {
          "sql": "WITH sum(Errors__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "conditional": {
          "sql": "WITH sum(Errors__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "distinct": {
          "sql": "WITH coalesce(uniqCombinedMerge(Sessions__0), 0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS u FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "mean": {
          "sql": "WITH sum(MeanDuration__0_sum) / sum(MeanDuration__0_count) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT __nm_inline_0 AS mean FROM spans)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "outputAlias": {
          "sql": "WITH sum(Requests__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName HAVING n > 1 ORDER BY n DESC)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "parametric": {
          "sql": "WITH quantileDDMerge(0.01, 0.95)(Latency__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS p FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "plain": {
          "sql": "WITH sum(Requests__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
        "twoCalls": {
          "sql": "WITH sum(Requests__0) AS __nm_inline_0, sum(Errors__0) AS __nm_inline_1, quantileDDMerge(0.01, 0.95)(Latency__0) AS __nm_inline_2, sum(MeanDuration__0_sum) / sum(MeanDuration__0_count) AS __nm_inline_3, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS requests, __nm_inline_1 / __nm_inline_0 AS rate, __nm_inline_2 AS p95, __nm_inline_3 AS mean FROM spans GROUP BY ServiceName HAVING rate > 0.1 ORDER BY p95 DESC)",
          "uses": [
            "read noemata_rollup_red_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('reads a call written ten times as one scalar and one stored column, also at the raw edges', async () => {
    const routed = await fixture(INLINE);
    const aligned = compiled(routed, REPEATED, window(START, END));
    const edged = compiled(routed, REPEATED, window(START + 17_000, END - 23_000));
    expect({ aligned: aligned.sql, edged: edged.sql, uses: edged.uses }).toMatchInlineSnapshot(`
      {
        "aligned": "WITH sum(Errors__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS e0, __nm_inline_0 + 1 AS e1, __nm_inline_0 + 2 AS e2, __nm_inline_0 + 3 AS e3, __nm_inline_0 + 4 AS e4, __nm_inline_0 + 5 AS e5, __nm_inline_0 + 6 AS e6, __nm_inline_0 + 7 AS e7, __nm_inline_0 > 0 AS firing FROM spans GROUP BY ServiceName HAVING __nm_inline_0 >= 1 ORDER BY e0 DESC)",
        "edged": "WITH sum(Errors__0) AS __nm_inline_0, spans AS (SELECT * FROM (SELECT ServiceName, _bucket, Errors__0 FROM noemata.noemata_rollup_red_1m_ca1cf7__c7473363 WHERE _bucket >= fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) UNION ALL SELECT __nm_rollup_0 AS ServiceName, __nm_rollup_1 AS _bucket, __nm_rollup_2 AS Errors__0 FROM (SELECT ResourceAttributes['service.name'] AS __nm_rollup_0, toStartOfInterval(Timestamp, INTERVAL 1 MINUTE, 'UTC') AS __nm_rollup_1, sumSimpleStateIf(toUInt64(1), StatusCode = 'Error') AS __nm_rollup_2 FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_rollup_covered_start:Int64}) OR Timestamp >= fromUnixTimestamp64Milli({_rollup_covered_end:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64}) GROUP BY __nm_rollup_0, __nm_rollup_1))) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS e0, __nm_inline_0 + 1 AS e1, __nm_inline_0 + 2 AS e2, __nm_inline_0 + 3 AS e3, __nm_inline_0 + 4 AS e4, __nm_inline_0 + 5 AS e5, __nm_inline_0 + 6 AS e6, __nm_inline_0 + 7 AS e7, __nm_inline_0 > 0 AS firing FROM spans GROUP BY ServiceName HAVING __nm_inline_0 >= 1 ORDER BY e0 DESC)",
        "uses": [
          "read noemata_rollup_red_1m_ca1cf7 edges both",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('refuses a call the rollup cannot answer and keeps the raw read', async () => {
    const routed = await fixture(INLINE);
    const cases = {
      unstored: 'SELECT ServiceName, max(Duration) AS m FROM spans GROUP BY ServiceName',
      exact: 'SELECT ServiceName, uniqExact(TraceId) AS m FROM spans GROUP BY ServiceName',
      levelScalar: 'SELECT ServiceName, countIf(Flag) AS n FROM flagged GROUP BY ServiceName',
      unaliased: 'SELECT ServiceName, count() FROM spans GROUP BY ServiceName',
      nestedUnaliased:
        'SELECT ServiceName, count() AS n, count() * 2 FROM spans GROUP BY ServiceName',
      outputColumn: 'SELECT ServiceName, count() AS Requests__0 FROM spans GROUP BY ServiceName',
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => [
          name,
          compiled(routed, sql, window(START, END)).uses,
        ]),
      ),
    ).toMatchInlineSnapshot(`
      {
        "exact": [
          "skipped noemata_rollup_red_1m_ca1cf7 measure: \`uniqExact(TraceId)\`: uniqExact over a uniqCombined state",
        ],
        "levelScalar": [
          "skipped noemata_rollup_red_1m_ca1cf7 measure: \`countIf(Flag)\` reads Flag, which the level's view table defines otherwise than @frames/views/spans/acceleration.resources.json#red",
        ],
        "nestedUnaliased": [
          "skipped noemata_rollup_red_1m_ca1cf7 output_name: a select item without an alias reads \`count()\`, and reading the call from @frames/views/spans/acceleration.resources.json#red would change the item's output column name",
        ],
        "outputColumn": [
          "skipped noemata_rollup_red_1m_ca1cf7 output_name: the output column Requests__0 has the name of a column the read of @frames/views/spans/acceleration.resources.json#red reads",
        ],
        "unaliased": [
          "skipped noemata_rollup_red_1m_ca1cf7 output_name: a select item without an alias reads \`count()\`, and reading the call from @frames/views/spans/acceleration.resources.json#red would change the item's output column name",
        ],
        "unstored": [
          "skipped noemata_rollup_red_1m_ca1cf7 measure: @frames/views/spans/acceleration.resources.json#red stores no state that \`max(Duration)\` reads",
        ],
      }
    `);
    routed.store.dispose();
  });

  it('holds a stored where by a WHERE conjunct, or by the condition of every call of a level that does not group', async () => {
    const routed = await fixture(INLINE_WHERE);
    const cases = {
      conjunct:
        "SELECT ServiceName, sumIf(Duration, StatusCode = 'Error') AS t FROM spans WHERE StatusCode = 'Error' GROUP BY ServiceName",
      scope: "SELECT sumIf(Duration, StatusCode = 'Error') AS t FROM spans",
      groupedScope:
        "SELECT ServiceName, sumIf(Duration, StatusCode = 'Error') AS t FROM spans GROUP BY ServiceName",
      everyRow: 'SELECT ServiceName, count() AS n FROM spans GROUP BY ServiceName',
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, { sql: text, uses }];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "conjunct": {
          "sql": "WITH sum(ErrorDuration__0) AS __nm_inline_0, spans AS (SELECT *, 'Error' AS StatusCode FROM noemata.noemata_rollup_errors_1m_ca1cf7__055895d7 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS t FROM spans WHERE StatusCode = 'Error' GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
        },
        "everyRow": {
          "sql": "WITH spans AS (SELECT ResourceAttributes, Timestamp, ResourceAttributes['service.name'] AS ServiceName FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, count() AS n FROM spans GROUP BY ServiceName)",
          "uses": [
            "skipped noemata_rollup_errors_1m_ca1cf7 rollup_filter: @frames/views/spans/acceleration.resources.json#errors keeps the rows where StatusCode = 'Error'; the level does not filter by that condition",
          ],
        },
        "groupedScope": {
          "sql": "WITH spans AS (SELECT Duration, ResourceAttributes, StatusCode, Timestamp, ResourceAttributes['service.name'] AS ServiceName FROM otel_traces WHERE Timestamp >= fromUnixTimestamp64Milli({_window_start:Int64}) AND Timestamp < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, sumIf(Duration, StatusCode = 'Error') AS t FROM spans GROUP BY ServiceName)",
          "uses": [
            "skipped noemata_rollup_errors_1m_ca1cf7 rollup_filter: @frames/views/spans/acceleration.resources.json#errors keeps the rows where StatusCode = 'Error'; the level does not filter by that condition",
          ],
        },
        "scope": {
          "sql": "WITH sum(ErrorDuration__0) AS __nm_inline_0, spans AS (SELECT * FROM noemata.noemata_rollup_errors_1m_ca1cf7__055895d7 WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT __nm_inline_0 AS t FROM spans)",
          "uses": [
            "read noemata_rollup_errors_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('reads a call over a timeseries table whose rollup stores its state beside a counter', async () => {
    const routed = await fixture(INLINE_SERIES, 'otel_metrics_sum');
    const cases = {
      largest: 'SELECT ServiceName, max(Value) AS m FROM sums GROUP BY ServiceName',
      counterSum:
        "SELECT ServiceName, sumIf(Value, MetricName = 'bytes') AS b FROM sums GROUP BY ServiceName",
    };
    expect(
      Object.fromEntries(
        Object.entries(cases).map(([name, sql]) => {
          const { sql: text, uses } = compiled(routed, sql, window(START, END));
          return [name, { sql: text, uses }];
        }),
      ),
    ).toMatchInlineSnapshot(`
      {
        "counterSum": {
          "sql": "WITH sum(Bytes__sum) AS __nm_inline_0, sums AS (SELECT * FROM noemata.noemata_rollup_sums_1m_ca1cf7__4d6f7e9f WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS b FROM sums GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_sums_1m_ca1cf7 edges none",
          ],
        },
        "largest": {
          "sql": "WITH max(Largest__0) AS __nm_inline_0, sums AS (SELECT * FROM noemata.noemata_rollup_sums_1m_ca1cf7__4d6f7e9f WHERE _bucket >= fromUnixTimestamp64Milli({_window_start:Int64}) AND _bucket < fromUnixTimestamp64Milli({_window_end:Int64})) SELECT * FROM (SELECT ServiceName, __nm_inline_0 AS m FROM sums GROUP BY ServiceName)",
          "uses": [
            "read noemata_rollup_sums_1m_ca1cf7 edges none",
          ],
        },
      }
    `);
    routed.store.dispose();
  });

  it('serves a steady occurrence of a prepared statement with inline calls without a compile, a demand, a match or a plan', async () => {
    const routed = await fixture(INLINE);
    const engine = createPreparingMockDBEngine(routed.compiler);
    const repeated = statement(REPEATED);
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      const occurrence = (context: DBQueryContext) => {
        repeated.plan(engine, routed.instance, context, {});
        const counts = accounting.engine.take();
        return { compiles: counts.compiles.prepared, rollups: counts.rollups };
      };
      expect({
        first: occurrence(window(START, END)),
        steady: occurrence(window(START + 5 * MINUTE, END + 5 * MINUTE)),
      }).toMatchInlineSnapshot(`
        {
          "first": {
            "compiles": 1,
            "rollups": {
              "definitionKeys": 0,
              "demands": 1,
              "inlinePlans": 1,
              "matches": 1,
              "offers": 1,
            },
          },
          "steady": {
            "compiles": 0,
            "rollups": {
              "definitionKeys": 0,
              "demands": 0,
              "inlinePlans": 0,
              "matches": 0,
              "offers": 0,
            },
          },
        }
      `);
    } finally {
      disableNodeAccounting();
    }
    routed.store.dispose();
  });
});

/** Microseconds per compile of `sql` by `compiler`, the median of five rounds of `count`. */
function perCompile(
  compiler: ViewCompiler,
  instance: Awaited<ReturnType<typeof fixture>>['instance'],
  sql: string,
  count: number,
): number {
  const query = clickhouseDialect.parseOrThrow(q.uncached, sql);
  const rounds: number[] = [];
  for (let round = 0; round < 6; round++) {
    const started = performance.now();
    for (let index = 0; index < count; index++) {
      compiler.compile(instance, query, window(START, END));
    }
    rounds.push(((performance.now() - started) * 1000) / count);
  }
  return rounds.slice(1).sort((a, b) => a - b)[2]!;
}

describe('rollup routing cost', () => {
  it('compiles a threshold-like level over twenty declarations that cannot answer and one that can', async () => {
    const routed = await fixture(CROWDED);
    const raw = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, { now: () => NOW });
    const count = process.env.NOEMATA_ROLLUP_BENCH === undefined ? 5 : 2000;
    const routedUs = perCompile(routed.compiler, routed.instance, THRESHOLD, count);
    const rawUs = perCompile(raw, routed.instance, THRESHOLD, count);
    // No declaration stores `Route`: each costs the lookups of its names.
    const unanswered = 'SELECT Route, Requests FROM spans GROUP BY Route';
    const refusedUs = perCompile(routed.compiler, routed.instance, unanswered, count);
    const unansweredRawUs = perCompile(raw, routed.instance, unanswered, count);
    if (process.env.NOEMATA_ROLLUP_BENCH !== undefined) {
      process.stdout.write(
        `routed ${routedUs.toFixed(1)} us, raw ${rawUs.toFixed(1)} us; ` +
          `none answers ${refusedUs.toFixed(1)} us, raw ${unansweredRawUs.toFixed(1)} us\n`,
      );
    }
    const uses = routed.compiler.compile(
      routed.instance,
      clickhouseDialect.parseOrThrow(q.uncached, THRESHOLD),
      window(START, END),
    ).resources.uses;
    expect(uses.filter((use) => 'rollup' in use)).toHaveLength(1);
    routed.store.dispose();
  });

  it('compiles a level that reads one conjunct as a dimension and drops one that every stored row holds', async () => {
    const routed = await fixture(ROW_EXPRESSIONS);
    const raw = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, { now: () => NOW });
    const count = process.env.NOEMATA_ROLLUP_BENCH === undefined ? 5 : 2000;
    const replaced =
      "SELECT ServiceName, Requests FROM spans WHERE Duration >= 1000 AND Route != '' GROUP BY ServiceName";
    const routedUs = perCompile(routed.compiler, routed.instance, replaced, count);
    const rawUs = perCompile(raw, routed.instance, replaced, count);
    if (process.env.NOEMATA_ROLLUP_BENCH !== undefined) {
      process.stdout.write(
        `replaced: routed ${routedUs.toFixed(1)} us, raw ${rawUs.toFixed(1)} us\n`,
      );
    }
    expect(compiled(routed, replaced, window(START, END)).uses).toEqual([
      'read noemata_rollup_slow_1m_ca1cf7 edges none',
    ]);
    routed.store.dispose();
  });

  it('compiles a threshold level that reads its aggregates by name, one call written ten times, and three distinct calls', async () => {
    const routed = await fixture(INLINE);
    const raw = new ViewCompiler(CLICKHOUSE_COMPILER_DRIVER, () => undefined, { now: () => NOW });
    const count = process.env.NOEMATA_ROLLUP_BENCH === undefined ? 5 : 2000;
    const levels = { names: NAMED_CALLS, repeated: REPEATED, distinct: THREE_CALLS };
    const timings = Object.entries(levels).map(([name, sql]) => ({
      name,
      routedUs: perCompile(routed.compiler, routed.instance, sql, count),
      rawUs: perCompile(raw, routed.instance, sql, count),
      reads: compiled(routed, sql, window(START, END)).uses.filter((use) => use.startsWith('read'))
        .length,
    }));
    if (process.env.NOEMATA_ROLLUP_BENCH !== undefined) {
      for (const { name, routedUs, rawUs } of timings) {
        process.stdout.write(
          `${name}: routed ${routedUs.toFixed(1)} us, raw ${rawUs.toFixed(1)} us\n`,
        );
      }
    }
    expect(timings.map(({ name, reads }) => [name, reads])).toEqual([
      ['names', 1],
      ['repeated', 1],
      ['distinct', 1],
    ]);
    routed.store.dispose();
  });
});
