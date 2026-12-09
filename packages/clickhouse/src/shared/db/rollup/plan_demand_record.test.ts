import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type {
  InstalledColumn,
  InstalledResources,
  InstalledRollup,
} from '@noemata/db/resources/installed_resources.ts';
import { NO_INSTALLED_RESOURCES } from '@noemata/db/resources/installed_resources.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import { planDemandRecord } from '@noemata/frames/shared/db/plan_demand_record.ts';
import { definitionKey } from '@noemata/frames/shared/db/resources/definition_keys.ts';
import { InstalledResourcesNode } from '@noemata/frames/shared/db/resources/installed_resources_node.ts';
import { ViewCompiler } from '@noemata/frames/shared/db/view_compiler.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { q, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { CLICKHOUSE_COMPILER_DRIVER } from '../../testing/clickhouse_compiler_driver.ts';
import { clickhouseColumnType } from '../clickhouse_column_type.ts';
import { clickhouseColumnCodec, clickhouseIndexType } from '../clickhouse_table_syntax.ts';
import { projectionItem } from '../clickhouse_resource_plan.ts';
import { clickhouseViewDialect } from '../query_compiler/lower_measures.ts';
import { installedRollupOf } from './installed_rollup.ts';
import { clickhouseRollupShapes } from './rollup_plan.ts';

const DEPLOYMENT = CLICKHOUSE_COMPILER_DRIVER.deployment;
const MINUTE = 60_000;
const NOW = Date.UTC(2026, 0, 2);
const START = Date.UTC(2026, 0, 1);
const END = START + 120 * MINUTE;
const FRAME = 'views/spans';

const SPANS: FrameDefinition = {
  view: {
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          timestamp: 'Timestamp',
          with: {
            ServiceName: "ResourceAttributes['service.name']",
            Route: "SpanAttributes['http.route']",
            IsError: "StatusCode = 'Error'",
            Requests: 'count()',
            Errors: 'countIf(IsError)',
            ErrorRate: 'Errors / Requests',
          },
        },
      },
      api: { table: { from: 'spans', where: "ServiceName = 'api'" } },
    },
  },
};

/** Imports `spans` and `api` from {@link SPANS}. */
const CHECKOUT: FrameDefinition = {
  view: { tables: {}, imports: { [FRAME]: { tables: ['spans', 'api'] } } },
};

/** A rollup of the error rate by service, and a stored column of the route. */
const RESOURCES: ResourcesFileDefinition = {
  resources: {
    red: {
      enabled: true,
      rollup: {
        from: 'spans',
        dimensions: ['ServiceName'],
        measures: ['ErrorRate'],
        variants: { '1m': { grain: '1m' } },
      },
    },
    route: {
      enabled: true,
      column: { table: 'spans', expression: "SpanAttributes['http.route']" },
    },
  },
};

const ROUTE_EXPRESSION = clickhouseDialect.parseExpressionOrThrow(
  q.uncached,
  "SpanAttributes['http.route']",
);

/** The installed column of the `route` resource of {@link RESOURCES}. */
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

/**
 * A compiler and view instance over {@link SPANS} whose discovery of
 * `otel_traces` reports the rollups of {@link RESOURCES} as installed and
 * covering the day before `NOW`, and `columns` as installed stored columns.
 */
async function fixture(columns: readonly InstalledColumn[] = [], frame = FRAME) {
  const files = {
    '@frames/views/spans.frame.json': SPANS,
    '@frames/views/checkout.frame.json': CHECKOUT,
    '@frames/views/spans/acceleration.resources.json': RESOURCES,
  };
  const store = (await createFrameFixture(files)).store({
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
  const { tables, views } = await store.resourceDeclarations();
  const declarations = new Map(
    [...tables.values()].flat().map((declaration) => [declaration.name, declaration]),
  );
  const rollups: InstalledRollup[] = [];
  for (const [name, derived] of clickhouseRollupShapes(
    { deployment: DEPLOYMENT, tables: views, declarations },
    DEPLOYMENT,
  )) {
    if ('shape' in derived) {
      rollups.push(
        installedRollupOf(derived.shape, {
          owner: { declaration: name, frame_id: FRAME },
          finer: null,
          covered: { fromMs: START - 60 * MINUTE, toMs: NOW },
          ready: true,
          nullableColumns: new Set(),
        }),
      );
    }
  }
  const resources: InstalledResources = {
    ...NO_INSTALLED_RESOURCES,
    rollups,
    columns: new Map(
      columns.map((column) => [definitionKey(column.expression, clickhouseDialect), column]),
    ),
  };
  const discovered = new InstalledResourcesNode(resources);
  const { invocation } = await store.resolveRouteView({ frame: { id: frame, query: {} } });
  const instance = new ViewInstanceNode(invocation, null, TEST_NODE_HOST);
  const compiler = new ViewCompiler(
    CLICKHOUSE_COMPILER_DRIVER,
    (table) => (table === 'otel_traces' ? discovered : undefined),
    { now: () => NOW },
  );
  return { store, instance, compiler };
}

/** The plan demand record of `sql` compiled under `context`, with the uses of its compile. */
function record(
  { compiler, instance }: Awaited<ReturnType<typeof fixture>>,
  sql: string,
  context: DBQueryContext,
) {
  const template = q.template(
    'select',
    {},
    () => clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode,
  );
  const compiled = compiler.compileStatement(
    instance,
    new InstanceStatement(template.bind({})),
    context,
  );
  return {
    record: planDemandRecord('plan', compiled.resources, clickhouseDialect),
    uses: compiled.resources.uses.map((use) => Object.keys(use)[0]),
  };
}

/** A context over the two hours from `START`, with a bucket interval of `bucket` minutes when given. */
function window(bucket?: number): DBQueryContext {
  if (bucket === undefined) {
    return { timerange: { start: START, end: END } };
  }
  const interval = { value: bucket, unit: 'minutes' as const };
  return { timerange: { start: START, end: END }, resolution: { interval }, interval };
}

describe('planDemandRecord', () => {
  it('expands a grouped level with a Map lookup, a placeholder filter, a page filter, a table aggregate and an inline aggregate', async () => {
    const compiled = await fixture();
    const result = record(
      compiled,
      'SELECT _time_bucket, Route, Requests, countIf(IsError) AS errors FROM api WHERE ServiceName != {skipped:String} GROUP BY _time_bucket, Route',
      { ...window(5), filters: [{ expression: "Route = '/checkout'" }] },
    );
    expect(result.record).toEqual({
      plan: 'plan',
      levels: [
        {
          table: 'otel_traces',
          view_table: 'views/spans#api',
          timestamp: 'Timestamp',
          group_by: [
            "SpanAttributes['http.route']",
            "toDateTime64(toStartOfInterval(Timestamp, INTERVAL {_time_bucket_count:UInt32} MINUTE, 'UTC'), 3, 'UTC')",
          ],
          where: [
            "ResourceAttributes['service.name'] != {skipped:String}",
            "ResourceAttributes['service.name'] = 'api'",
            "SpanAttributes['http.route'] = {_filter_0_0:String}",
          ],
          aggregates: ['count()', "countIf(StatusCode = 'Error')"],
          rows: [
            "ResourceAttributes['service.name']",
            "SpanAttributes['http.route']",
            "toDateTime64(toStartOfInterval(Timestamp, INTERVAL {_time_bucket_count:UInt32} MINUTE, 'UTC'), 3, 'UTC')",
          ],
        },
      ],
    });
    compiled.store.dispose();
  });

  it('renders declared bodies with the view document interning table', async () => {
    const compiled = await fixture();
    const sql = 'SELECT Route, count() AS n FROM spans GROUP BY Route';
    const template = q.template(
      'select',
      {},
      () => clickhouseDialect.parseOrThrow(q.uncached, sql) as QuerySelectNode,
    );
    const { resources } = compiled.compiler.compileStatement(
      compiled.instance,
      new InstanceStatement(template.bind({})),
      window(),
    );
    const relation = resources.levelPlan!.view.relations.get('spans')!;
    const { body } = relation.preparation.result.scalars.get('Route')!;
    const before = body.keptAST('clickhouse');
    const record = planDemandRecord('plan', resources, clickhouseDialect);
    const kept = body.keptAST('clickhouse');
    planDemandRecord('plan', resources, clickhouseDialect);
    expect({
      before,
      group_by: 'refused' in record.levels[0]! ? null : record.levels[0]!.group_by,
      region: kept?.region === relation.cached.layer.astRegion,
      keptAfterSecondRecord: body.keptAST('clickhouse') === kept,
    }).toEqual({
      before: undefined,
      group_by: ["SpanAttributes['http.route']"],
      region: true,
      keptAfterSecondRecord: true,
    });
  });

  it('lists the rows of an ungrouped level and the inner level of a nested query', async () => {
    const compiled = await fixture();
    expect({
      ungrouped: record(compiled, 'SELECT Route, Duration FROM spans WHERE Duration > 100', {})
        .record,
      nested: record(
        compiled,
        'SELECT max(n) AS most FROM (SELECT Route, Requests AS n FROM spans GROUP BY Route)',
        window(),
      ).record,
    }).toEqual({
      ungrouped: {
        plan: 'plan',
        levels: [
          {
            table: 'otel_traces',
            view_table: 'views/spans#spans',
            timestamp: 'Timestamp',
            group_by: [],
            where: ['Duration > 100'],
            aggregates: [],
            rows: ['Duration', "SpanAttributes['http.route']"],
          },
        ],
      },
      nested: {
        plan: 'plan',
        levels: [
          {
            table: 'otel_traces',
            view_table: 'views/spans#spans',
            timestamp: 'Timestamp',
            group_by: ["SpanAttributes['http.route']"],
            where: [],
            aggregates: ['count()'],
            rows: ["SpanAttributes['http.route']"],
          },
        ],
      },
    });
    compiled.store.dispose();
  });

  it('names the view table of a base table, a derived table and the tables a view imports', async () => {
    const own = await fixture();
    const imported = await fixture([], 'views/checkout');
    const sql = (table: string) => `SELECT Route, Requests FROM ${table} GROUP BY Route`;
    const viewTables = (compiled: Awaited<ReturnType<typeof fixture>>, table: string) =>
      record(compiled, sql(table), window()).record.levels.map((level) => level.view_table);
    expect({
      base: viewTables(own, 'spans'),
      derived: viewTables(own, 'api'),
      imported: viewTables(imported, 'spans'),
      imported_derived: viewTables(imported, 'api'),
    }).toEqual({
      base: ['views/spans#spans'],
      derived: ['views/spans#api'],
      imported: ['views/checkout#spans'],
      imported_derived: ['views/checkout#api'],
    });
    own.store.dispose();
    imported.store.dispose();
  });

  it('lists the table and the refusal code of a level whose demand refuses', async () => {
    const compiled = await fixture();
    expect(
      record(compiled, 'SELECT Route, row_number() OVER () AS n FROM spans', {}).record,
    ).toEqual({
      plan: 'plan',
      levels: [{ table: 'otel_traces', view_table: 'views/spans#spans', refused: 'window' }],
    });
    compiled.store.dispose();
  });

  it('describes the raw demand of a level that reads a rollup', async () => {
    const compiled = await fixture();
    const result = record(
      compiled,
      'SELECT ServiceName, ErrorRate FROM spans GROUP BY ServiceName',
      window(),
    );
    expect(result).toEqual({
      record: {
        plan: 'plan',
        levels: [
          {
            table: 'otel_traces',
            view_table: 'views/spans#spans',
            timestamp: 'Timestamp',
            group_by: ["ResourceAttributes['service.name']"],
            where: [],
            aggregates: ["countIf(StatusCode = 'Error') / count()"],
            rows: ["ResourceAttributes['service.name']"],
          },
        ],
      },
      uses: ['rollup'],
    });
    compiled.store.dispose();
  });

  it('writes the expression of a scalar whose stored column the level reads', async () => {
    const compiled = await fixture([ROUTE_COLUMN]);
    const result = record(
      compiled,
      "SELECT Route, count() AS n FROM spans WHERE SpanAttributes['http.route'] != '' GROUP BY Route",
      window(),
    );
    expect(result).toEqual({
      record: {
        plan: 'plan',
        levels: [
          {
            table: 'otel_traces',
            view_table: 'views/spans#spans',
            timestamp: 'Timestamp',
            group_by: ["SpanAttributes['http.route']"],
            where: ["SpanAttributes['http.route'] != ''"],
            aggregates: ['count()'],
            rows: ['SpanAttributes', "SpanAttributes['http.route']"],
          },
        ],
      },
      uses: ['skipped_rollup', 'stored_column'],
    });
    compiled.store.dispose();
  });
});
