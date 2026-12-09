import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { DeclaredResource } from '@noemata/db/resources/db_resource.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
} from '@noemata/db/resources/installed_resources.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type { ResourceContext } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import { resourceTableOf } from '@noemata/frames/shared/testing/resource_table.ts';
import { createTestClient } from '../testing/test_client.ts';
import { uniqueTestPrefix } from '../testing/unique_test_prefix.ts';
import { parameterizedRelationOf } from '../testing/clickhouse_view_fixtures.ts';
import { typedDeclarations } from './typed_declarations.ts';
import type { ResourceAction } from './resources/resource_steps.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import {
  acceleratorsQuery,
  clickhouseResourceNames,
  droppableAccelerators,
  planClickHouseResourceRemoval,
  planClickHouseResources,
  type Accelerator,
} from './clickhouse_resource_plan.ts';

let client: ClickHouseClientLike;
const lifetime = new AbortController();

beforeAll(() => {
  client = createTestClient();
});

afterAll(async () => {
  lifetime.abort();
  await client.close();
});

const FILE = '@frames/acceleration/otel.resources.json';
/** The frame hosting the fixture resources file. */
const HOST = '@opentelemetry/views/logs';

function declared(key: string, resource: DeclaredResource['resource']): DeclaredResource {
  return {
    name: `${FILE}#${key}`,
    table: `${HOST}#logs`,
    async: false,
    frameId: HOST,
    resource,
  };
}

const DECLARED: DeclaredResource[] = [
  declared('pod_name', {
    column: { expression: "ResourceAttributes['k8s.pod.name']", index: 'bloom_filter' },
  }),
  declared('hour', {
    column: { expression: "toStartOfHour(Timestamp, 'UTC')", type: 'DateTime', index: 'minmax' },
  }),
  declared('body_text', { column: { expression: 'Body', index: 'text' } }),
  declared('by_pod', {
    projection: { order_by: ["ResourceAttributes['k8s.pod.name']", 'Timestamp'] },
  }),
  declared('by_hour', {
    projection: {
      order_by: ["toStartOfHour(Timestamp, 'UTC')"],
      columns: ['Body', "ResourceAttributes['k8s.pod.name']"],
    },
  }),
];

async function createLogsTable(extraColumns = ''): Promise<string> {
  const table = uniqueTestPrefix('resource_plan');
  await command(
    `CREATE TABLE ${table} (
      Timestamp DateTime64(9),
      ServiceName LowCardinality(String),
      Body String,
      ResourceAttributes Map(LowCardinality(String), String)${extraColumns}
    ) ENGINE = MergeTree ORDER BY (ServiceName, Timestamp)`,
  );
  await command(
    `INSERT INTO ${table} (Timestamp, ServiceName, Body, ResourceAttributes) VALUES
      (toDateTime64(1790000000, 9), 'cart', 'checkout failed', map('k8s.pod.name', 'cart-1')),
      (toDateTime64(1790003600, 9), 'cart', 'checkout done', map('k8s.pod.name', 'cart-2')),
      (toDateTime64(1790007200, 9), 'ads', 'served', map())`,
  );
  return table;
}

async function command(query: string): Promise<void> {
  await client.command({ query, abort_signal: lifetime.signal });
}

async function rows<T>(query: string): Promise<T[]> {
  const response = await client.query({
    query,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  return response.json<T>();
}

/** Returns the drop steps for catalog-listed accelerators on `table` outside `keep`. */
async function removal(
  table: string,
  installed: InstalledResources,
  keep: ReadonlySet<string>,
): Promise<ResourceAction[]> {
  const { sql, parameters } = acceleratorsQuery(table, 'default');
  const response = await client.query({
    query: sql,
    query_params: parameters,
    format: 'JSONEachRow',
    abort_signal: lifetime.signal,
  });
  const present = await response.json<Accelerator>();
  return planClickHouseResourceRemoval(table, droppableAccelerators(installed, present, keep));
}

/** The fixture's `logs` view table over `table`, which the column declarations target. */
function contextOf(table: string, declared: readonly DeclaredResource[]): ResourceContext {
  return {
    deployment: 'noemata',
    tables: new Map([
      [
        `${HOST}#logs`,
        resourceTableOf(table, parameterizedRelationOf('logs', { table, scalars: new Map() })),
      ],
    ]),
    declarations: new Map(declared.map((declaration) => [declaration.name, declaration])),
  };
}

/** `declared` with the stored column types ClickHouse gives on `table`. */
function typedOn(table: string, declared: readonly DeclaredResource[]) {
  return typedDeclarations(
    table,
    declared,
    async <T>(query: QueryObject) => {
      const response = await client.query({
        query: query.sql,
        query_params: query.parameters ?? {},
        format: 'JSONEachRow',
        abort_signal: lifetime.signal,
      });
      return response.json<T>();
    },
    contextOf(table, declared),
  );
}

/**
 * The plan of accelerators `declared` on `table` with the stored column
 * types ClickHouse gives, as the installer plans.
 */
async function plan(
  table: string,
  declared: readonly DeclaredResource[],
  installed: InstalledResources,
) {
  const typed = await typedOn(table, declared);
  return planClickHouseResources(table, typed, installed, {
    ...contextOf(table, typed),
    nowMs: Date.now(),
    deployment: 'noemata',
    database: 'default',
    stableViews: new Map(),
    targetComments: new Map(),
    columnComments: new Map(),
  }).steps;
}

/**
 * Runs metadata and mutation steps in order, then waits for started mutations.
 * Skips ledger changes, which installer tests cover separately.
 */
async function run(table: string, steps: readonly ResourceAction[]): Promise<void> {
  for (const step of steps) {
    if ('ledger' in step) {
      continue;
    }
    if (!('metadata' in step) && !('mutation' in step)) {
      throw new Error('An accelerator plan has only ledger, metadata and mutation steps');
    }
    await command('metadata' in step ? step.metadata.sql : step.mutation.sql);
  }
  for (let attempt = 0; attempt < 100; attempt++) {
    const [pending] = await rows<{ pending: number }>(
      `SELECT toUInt32(count()) AS pending FROM system.mutations WHERE database = currentDatabase() AND table = '${table}' AND is_done = 0`,
    );
    if (pending!.pending === 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Mutations on ${table} did not finish`);
}

/** The table's catalog, as the tests compare it: columns with their defaults, indexes, and projections. */
async function catalog(table: string) {
  const where = `database = currentDatabase() AND table = '${table}'`;
  const [columns, indexes, projections] = await Promise.all([
    rows<{ name: string; type: string; default_kind: string; default_expression: string }>(
      `SELECT name, type, default_kind, default_expression FROM system.columns WHERE ${where} AND default_kind != '' ORDER BY name`,
    ),
    rows<{ name: string; type_full: string; expr: string }>(
      `SELECT name, type_full, expr FROM system.data_skipping_indices WHERE ${where} ORDER BY name`,
    ),
    rows<{ name: string; query: string }>(
      `SELECT name, query FROM system.projections WHERE ${where} ORDER BY name`,
    ),
  ]);
  return { columns, indexes, projections };
}

/**
 * The installed resources of `table`, read from the catalog the way discovery
 * reads it. The tests skip the ledger, so no object has an owner and each
 * counts as materialized, as discovery counts an object the ledger does not record.
 */
async function installedOf(table: string): Promise<InstalledResources> {
  const { columns, indexes, projections } = await catalog(table);
  const [sorting] = await Promise.all([
    rows<{ name: string; sorting_key: string[] }>(
      `SELECT name, sorting_key FROM system.projections WHERE database = currentDatabase() AND table = '${table}'`,
    ),
  ]);
  return {
    ...NO_INSTALLED_RESOURCES,
    columns: new Map(
      columns
        .filter((column) => column.default_kind === 'MATERIALIZED')
        .map((column) => {
          const expression = clickhouseDialect.parseExpressionOrRaw(
            q.uncached,
            column.default_expression,
          );
          return [
            structuralKey(expression),
            {
              name: column.name,
              expression,
              type: column.type,
              exact: true,
              substitutable: true,
              scoped: null,
              retired: false,
              owner: null,
              materialized: true,
            },
          ];
        }),
    ),
    indexes: indexes.map((index) => ({
      name: index.name,
      expression: clickhouseDialect.parseExpressionOrRaw(q.uncached, index.expr),
      type: index.type_full,
      owner: null,
      materialized: true,
    })),
    projections: projections.map((projection) => ({
      name: projection.name,
      columns: 'all',
      orderBy: (sorting.find((row) => row.name === projection.name)?.sorting_key ?? []).map((key) =>
        clickhouseDialect.parseExpressionOrRaw(q.uncached, key),
      ),
      owner: null,
      materialized: true,
    })),
  };
}

/** Replaces the generated `__nm_` names with their order of appearance, so the snapshot survives a hash change. */
function withStableNames<T>(value: T): T {
  const names = new Map<string, string>();
  return JSON.parse(
    JSON.stringify(value).replace(/__nm_[0-9a-f]{8}/g, (name) => {
      if (!names.has(name)) {
        names.set(name, `__nm_${names.size}`);
      }
      return names.get(name)!;
    }),
  ) as T;
}

describe('the ClickHouse resource plan', () => {
  it('installs columns, indexes and projections that serve reads, and removes them in reverse', async () => {
    const table = await createLogsTable();
    await run(table, await plan(table, DECLARED, NO_INSTALLED_RESOURCES));

    expect(withStableNames(await catalog(table))).toMatchSnapshot();
    const installed = await installedOf(table);
    expect(await plan(table, DECLARED, installed)).toEqual([]);

    const [podColumn] = [...installed.columns.values()].filter(
      (column) => column.type === 'LowCardinality(String)',
    );
    expect(
      await rows(
        `SELECT ${podColumn!.name} AS pod, toUInt32(count()) AS rows FROM ${table} GROUP BY pod ORDER BY pod`,
      ),
    ).toEqual([
      { pod: '', rows: 1 },
      { pod: 'cart-1', rows: 1 },
      { pod: 'cart-2', rows: 1 },
    ]);

    const kept = await removal(
      table,
      installed,
      clickhouseResourceNames(
        await typedOn(table, DECLARED),
        installed,
        contextOf(table, DECLARED),
      ),
    );
    expect(kept).toEqual([]);
    await run(table, await removal(table, installed, new Set()));
    expect(await catalog(table)).toEqual({ columns: [], indexes: [], projections: [] });
  });

  it("indexes and projects the exporter's column instead of adding one", async () => {
    const table = await createLogsTable(
      ",\n      `__otel_materialized_k8s.pod.name` LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name']",
    );
    const accelerators = DECLARED.filter(({ name }) => /#(pod_name|by_pod)$/.test(name));
    await run(table, await plan(table, accelerators, await installedOf(table)));

    expect(withStableNames(await catalog(table))).toMatchSnapshot();
    const installed = await installedOf(table);
    await run(table, await removal(table, installed, new Set()));
    expect((await catalog(table)).columns.map((column) => column.name)).toEqual([
      '__otel_materialized_k8s.pod.name',
    ]);
  });

  it('drops a column omitted from discovery because another column stores its expression', async () => {
    const table = await createLogsTable(
      ",\n      `__otel_materialized_k8s.pod.name` LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name']",
    );
    await command(
      `ALTER TABLE ${table} ADD COLUMN __nm_shadowed LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name']`,
    );
    const installed = await installedOf(table);
    const discovered = [...installed.columns.values()].map(({ name }) => name);
    await run(table, await removal(table, installed, new Set()));
    expect({
      discovered,
      after: (await catalog(table)).columns.map((column) => column.name),
    }).toEqual({
      discovered: ['__otel_materialized_k8s.pod.name'],
      after: ['__otel_materialized_k8s.pod.name'],
    });
  });
});
