import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  DEPLOYMENT_SETTINGS_PATH,
  deploymentSettingsFile,
  type CollectSchemaOwner,
} from '@noemata/cwd/deployment/settings';
import { textContents } from '@noemata/cwd/file_system';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import type { ResourceDeclarations } from '@noemata/frames/shared/store/frame_store.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../testing/clickhouse_test_view_dialect.ts';
import { createCollectorTables } from '../../testing/collector_tables.ts';
import { createTestClient } from '../../testing/test_client.ts';
import { uniqueTestPrefix } from '../../testing/unique_test_prefix.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { ClickHouseResourceInstaller } from '../resources/resource_installer.ts';
import { fileResourceLedger, resourceLedgerLayers } from '../resources/resource_ledger_store.ts';
import { clickhouseResourceSQL } from '../resources/resource_sql.ts';
import { summarizeStep } from '../resources/resource_steps.ts';

const logger = new ServerLoggerProvider({ level: 'error' }).get();

/** Resource attributes stored in the exporter's `MATERIALIZED` columns of `otel_logs`. */
const ATTRIBUTES = [
  'deployment.environment.name',
  'k8s.cluster.name',
  'k8s.container.name',
  'k8s.deployment.name',
  'k8s.namespace.name',
  'k8s.node.name',
  'k8s.pod.name',
  'k8s.pod.uid',
];

const EXPRESSIONS = ATTRIBUTES.map((attribute) => `ResourceAttributes['${attribute}']`);

/**
 * The skip indexes that the `logs_k8s_namespace_name` and `logs_k8s_pod_name`
 * entries declare when the owner of `collect.schema` is `noemata`.
 */
const INDEXED = [
  { expression: "ResourceAttributes['k8s.namespace.name']", type: 'bloom_filter(0.01)' },
  { expression: "ResourceAttributes['k8s.pod.name']", type: 'bloom_filter(0.01)' },
];

/** Temporary directory for the ledger files. */
let root: string;
/** Sends the statements that create and drop the databases. */
let admin: ClickHouseClientLike;
const lifetime = new AbortController();
const signal = lifetime.signal;
const databases: string[] = [];

beforeAll(async () => {
  admin = createTestClient();
  root = await mkdtemp(join(tmpdir(), 'pack-logs-columns-'));
});

afterAll(async () => {
  lifetime.abort();
  await Promise.all(
    databases.map((database) => admin.command({ query: `DROP DATABASE IF EXISTS ${database}` })),
  );
  await admin.close();
  await rm(root, { force: true, recursive: true });
});

/**
 * Runs `work` with the `column` entries of the `@opentelemetry` pack on
 * `otel_logs` and, when `owner` is `noemata`, the pack's `otel_logs` table
 * entry, in a revision that records `owner` as the owner of
 * `collect.schema`. The declarations read the store's views, so the store is
 * open until `work` settles.
 */
async function withLogsDeclarations<T>(
  owner: CollectSchemaOwner,
  work: (declarations: ResourceDeclarations) => Promise<T>,
): Promise<T> {
  const fixture = await createFrameFixture({
    ...packFiles(),
    [DEPLOYMENT_SETTINGS_PATH]: textContents(
      deploymentSettingsFile({
        db: { clickhouse: { cluster: 'default' } },
        collect: { schema: { owner } },
        integrations: {},
      }).contents,
    ),
  });
  const store = fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    const all = await store.resourceDeclarations();
    return await work({
      tables: new Map([
        [
          'otel_logs',
          (all.tables.get('otel_logs') ?? []).filter(({ resource }) => 'column' in resource),
        ],
      ]),
      views: all.views,
      errors: new Map(),
      tableDeclarations: all.tableDeclarations.filter(({ name }) => name === 'otel_logs'),
    });
  } finally {
    store.dispose();
  }
}

/** A deployment named like its database, which is the default database of its connection. */
async function deployment() {
  const database = uniqueTestPrefix('pack_logs_columns');
  databases.push(database);
  await admin.command({ query: `CREATE DATABASE ${database}` });
  return deploymentOf(database, database);
}

/** The deployment `name` with its own ledger, whose connection has `database` as its default database. */
function deploymentOf(name: string, database: string) {
  const client = createTestClient({ database });
  const sql = clickhouseResourceSQL(client);
  const installer = new ClickHouseResourceInstaller({
    sql,
    ledger: fileResourceLedger({
      layers: resourceLedgerLayers(new HostWorkingDirectory({ cwd: join(root, name) })),
      database,
      signal,
    }),
    deployment: name,
    database,
    logger,
    clock: { now: async () => Date.now(), sleep: async () => {} },
    onProgress: () => {},
  });
  return {
    database,
    client,
    /** Another deployment that reads the same database. */
    other: () => deploymentOf(uniqueTestPrefix('pack_logs_columns_reader'), database),
    /** Plans and runs the phases of a publication and returns what the plan reports. */
    publish: async (declarations: ResourceDeclarations) => {
      const plan = await installer.plan(declarations, signal);
      await installer.assertGrants(plan, signal);
      await installer.install(plan, signal);
      await installer.activate(plan, signal);
      await installer.release(plan, signal);
      await installer.converge(plan, signal);
      return {
        steps: plan.tables.flatMap(({ steps }) => steps).length,
        created: plan.tables
          .flatMap(({ steps }) => steps.map((step) => summarizeStep(step).description))
          .filter((description) => description.startsWith('Create the table')),
        refusals: plan.refusals.map(({ reason }) => reason),
        notices: plan.notices.map(({ message }) => message),
      };
    },
    /** The `MATERIALIZED` columns of `otel_logs`, by expression. */
    stored: async () => {
      const rows = await sql.query<{ name: string; type: string; expression: string }>(
        `SELECT name, type, default_expression AS expression FROM system.columns
         WHERE database = {database:String} AND table = 'otel_logs' AND default_kind = 'MATERIALIZED'
         ORDER BY expression`,
        { database },
        signal,
      );
      return rows;
    },
    /** The `__nm_*` skip indexes of `otel_logs`, with the expression of the stored column each is on. */
    indexed: async () => {
      const rows = await sql.query<{ expression: string; type: string }>(
        `SELECT columns.default_expression AS expression, indexes.type_full AS type
         FROM system.data_skipping_indices AS indexes
         INNER JOIN system.columns AS columns
           ON columns.database = indexes.database AND columns.table = indexes.table
           AND columns.name = replaceAll(indexes.expr, '\`', '')
         WHERE indexes.database = {database:String} AND indexes.table = 'otel_logs'
           AND startsWith(indexes.name, '__nm_')
         ORDER BY expression`,
        { database },
        signal,
      );
      return rows;
    },
  };
}

it.for(['noemata', 'collector'] as const)(
  'declares one column entry for each attribute the exporter stores, and the table under `noemata` (%s)',
  async (owner) => {
    const declared = await withLogsDeclarations(owner, async ({ tables, tableDeclarations }) => ({
      expressions: tables
        .get('otel_logs')!
        .map(({ resource }) => ('column' in resource ? resource.column.expression : null))
        .sort(),
      tables: tableDeclarations.map(({ name, table }) => ({ name, managed: table.managed })),
    }));
    expect(declared).toEqual({
      expressions: EXPRESSIONS,
      tables: owner === 'noemata' ? [{ name: 'otel_logs', managed: true }] : [],
    });
  },
);

it('adds the eight stored columns and the two indexes to a table that publication creates', async () => {
  const a = await deployment();
  try {
    const { first, stored, indexed, second } = await withLogsDeclarations(
      'noemata',
      async (declarations) => ({
        first: await a.publish(declarations),
        stored: await a.stored(),
        indexed: await a.indexed(),
        second: await a.publish(declarations),
      }),
    );

    expect({
      first: { created: first.created, refusals: first.refusals, notices: first.notices },
      expressions: stored.map(({ expression }) => expression),
      types: [...new Set(stored.map(({ type }) => type))],
      named: stored.every(({ name }) => name.startsWith('__nm_')),
      indexed,
      second,
    }).toEqual({
      first: {
        created: [
          `Create the table ${a.database}.otel_logs, owned by the deployment "${a.database}"`,
        ],
        refusals: [],
        notices: [],
      },
      expressions: EXPRESSIONS,
      types: ['LowCardinality(String)'],
      named: true,
      indexed: INDEXED,
      second: { steps: 0, created: [], refusals: [], notices: [] },
    });
  } finally {
    await a.client.close();
  }
});

/** Adds the columns that the collector 0.160.0 exporter creates to `otel_logs`. */
async function addExporterColumns(client: ClickHouseClientLike, database: string): Promise<void> {
  await client.command({
    query: `ALTER TABLE ${database}.otel_logs ${ATTRIBUTES.map(
      (attribute) =>
        `ADD COLUMN \`__otel_materialized_${attribute}\` LowCardinality(String) MATERIALIZED ResourceAttributes['${attribute}'] CODEC(ZSTD(1))`,
    ).join(', ')}`,
    abort_signal: signal,
  });
}

const EXPORTER_COLUMNS = ATTRIBUTES.map((attribute) => ({
  name: `__otel_materialized_${attribute}`,
  expression: `ResourceAttributes['${attribute}']`,
}));

it.for([
  { owner: 'collector' as const, adopted: false, indexed: [] },
  { owner: 'noemata' as const, adopted: true, indexed: INDEXED },
])(
  "reads the exporter's stored columns and adds no column ($owner)",
  async ({ owner, adopted, indexed }) => {
    const a = await deployment();
    try {
      await createCollectorTables(a.client, {
        database: a.database,
        // With `noemata`, the deployment has adopted the exporter's table.
        owner: adopted ? a.database : null,
        engine: 'MergeTree',
        tables: ['otel_logs'],
        signal,
      });
      await addExporterColumns(a.client, a.database);
      const { first, second } = await withLogsDeclarations(owner, async (declarations) => ({
        first: await a.publish(declarations),
        second: await a.publish(declarations),
      }));

      expect({
        first: {
          // The collector's table gets no statement. The owner adds the two indexes.
          changed: first.steps > 0,
          created: first.created,
          refusals: first.refusals,
          notices: first.notices,
        },
        second,
        stored: (await a.stored()).map(({ name, expression }) => ({ name, expression })),
        indexed: await a.indexed(),
      }).toEqual({
        first: { changed: adopted, created: [], refusals: [], notices: [] },
        second: { steps: 0, created: [], refusals: [], notices: [] },
        stored: EXPORTER_COLUMNS,
        indexed,
      });
    } finally {
      await a.client.close();
    }
  },
);

it('plans no statement under `collector` for a table that its owner indexed', async () => {
  const a = await deployment();
  const b = a.other();
  try {
    await withLogsDeclarations('noemata', a.publish);
    const stored = await a.stored();
    const { first, second } = await withLogsDeclarations('collector', async (declarations) => ({
      first: await b.publish(declarations),
      second: await b.publish(declarations),
    }));

    expect({
      first,
      second,
      stored: await b.stored(),
      indexed: await b.indexed(),
    }).toEqual({
      first: { steps: 0, created: [], refusals: [], notices: [] },
      second: { steps: 0, created: [], refusals: [], notices: [] },
      stored,
      indexed: INDEXED,
    });
  } finally {
    await Promise.all([a.client.close(), b.client.close()]);
  }
});
