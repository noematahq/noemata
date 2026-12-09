import { lastValueFrom } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planSQL } from '@noemata/frames/shared/db/engine_plan.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { ViewInstanceNode } from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { q } from '@noemata/sql/query_node.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { serializeResources } from '../testing/serialize_resources.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import { memoryResourceLedger } from '../testing/memory_resource_ledger.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { discoverClickHouseResources, engineCatalogRead } from './clickhouse_discover.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';
import type { ResourceLedgerReader } from './resources/resource_ledger_store.ts';

const logger = new ServerLoggerProvider().get();
const NEVER_ABORT = new AbortController().signal;
const POD = '__otel_materialized_k8s.pod.name';

/**
 * Discovery against a real catalog: a MergeTree table with a
 * Map column, a `MATERIALIZED` column over one of its keys added after the
 * first insert, skip indexes, a `SELECT *` projection, and a projection with
 * explicit columns.
 */
describe('ClickHouse resource discovery (integration)', () => {
  let client: ClickHouseClientLike;
  let table = '';

  /** A fresh engine: catalog lookups are replayed from an engine's cache, so a second read needs its own. */
  function engine(ledger: ResourceLedgerReader = NO_RESOURCE_LEDGER): DBEngine {
    return createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: createTestDispatch(client),
      connection: createTestConnection(),
      logger,
      deployment: 'noemata',
      ledger,
    });
  }

  beforeAll(async () => {
    client = createTestClient();
    table = `otel_logs_resources_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await client.command({
      query: `CREATE TABLE ${table} (
        Timestamp DateTime64(9),
        ServiceName LowCardinality(String),
        ResourceAttributes Map(LowCardinality(String), String),
        INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
        PROJECTION proj_service_time (SELECT * ORDER BY ServiceName, Timestamp)
      ) ENGINE = MergeTree ORDER BY Timestamp`,
    });
    await client.insert({
      table,
      format: 'JSONEachRow',
      values: [
        { Timestamp: 1, ServiceName: 'web', ResourceAttributes: { 'k8s.pod.name': 'web-1' } },
        { Timestamp: 2, ServiceName: 'web', ResourceAttributes: { 'k8s.pod.name': 'web-2' } },
        { Timestamp: 3, ServiceName: 'api', ResourceAttributes: { 'k8s.pod.name': 'web-1' } },
        { Timestamp: 4, ServiceName: 'api', ResourceAttributes: { 'host.name': 'node-a' } },
      ],
    });
    // Added after the insert, so the part written above does not store it.
    await client.command({
      query: `ALTER TABLE ${table} ADD COLUMN \`${POD}\` LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name']`,
    });
    // A column whose type converts its expression's values, which no query may read in its place.
    await client.command({
      query: `ALTER TABLE ${table} ADD COLUMN __nm_code UInt64 MATERIALIZED ResourceAttributes['code']`,
    });
    await client.command({
      query: `ALTER TABLE ${table} ADD COLUMN __nm_code_length UInt64 MATERIALIZED length(ResourceAttributes['code'])`,
    });
    await client.command({
      query: `ALTER TABLE ${table} ADD INDEX idx_pod \`${POD}\` TYPE bloom_filter(0.01) GRANULARITY 1`,
    });
    await client.command({
      query: `ALTER TABLE ${table} ADD PROJECTION proj_pod (SELECT \`${POD}\`, Timestamp ORDER BY \`${POD}\`)`,
    });
  });

  afterAll(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    await client.close();
  });

  it('reads physical column names, stored columns, indexes, and projections in one query, including for a qualified table', async () => {
    const [resources, one] = await discoverClickHouseResources({
      tables: [table, 'system.one'],
      read: engineCatalogRead(engine().query),
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      signal: NEVER_ABORT,
    });
    expect(serializeResources(one!)).toEqual({
      columns: {},
      indexes: {},
      projections: {},
      rollups: 0,
      unnarrowable: [],
      physicalColumns: ['dummy'],
    });
    expect(serializeResources(resources!)).toEqual({
      columns: {
        [POD]: {
          expression: "ResourceAttributes['k8s.pod.name']",
          type: 'LowCardinality(String)',
          exact: true,
          substitutable: true,
        },
        __nm_code: {
          expression: "ResourceAttributes['code']",
          type: 'UInt64',
          exact: false,
          substitutable: true,
        },
        __nm_code_length: {
          expression: "length(ResourceAttributes['code'])",
          type: 'UInt64',
          exact: true,
          substitutable: true,
        },
      },
      indexes: {
        idx_pod: { expression: `\`${POD}\``, type: 'bloom_filter(0.01)' },
        idx_res_attr_key: { expression: 'mapKeys(ResourceAttributes)', type: 'bloom_filter(0.01)' },
      },
      projections: {
        proj_pod: { columns: ['Timestamp', POD], order_by: [`\`${POD}\``] },
        proj_service_time: { columns: 'all', order_by: ['ServiceName', 'Timestamp'] },
      },
      rollups: 0,
      unnarrowable: [],
      physicalColumns: [
        'ResourceAttributes',
        'ServiceName',
        'Timestamp',
        '__nm_code',
        '__nm_code_length',
        POD,
      ],
    });
  });

  it('returns no rows when a physical table lacks the route param column', async () => {
    /** Builds a frame scoped by `param`; its `logs` table reads the test table and declares `scalars`. */
    const frame = (param: string, scalars: Record<string, string> = {}) => ({
      scope: { params: [param] },
      view: {
        tables: { logs: { table: { from: table, timestamp: 'Timestamp', with: scalars } } },
      },
    });
    const store = (
      await createFrameFixture({
        '@frames/services/{ServiceName}/index.frame.json': frame('ServiceName'),
        '@frames/hosts/{HostName}/index.frame.json': frame('HostName'),
        '@frames/nodes/{HostName}/index.frame.json': frame('HostName', {
          HostName: "ResourceAttributes['host.name']",
        }),
        '@frames/partitions/{PartitionId}/index.frame.json': {
          scope: { params: [{ PartitionId: '_partition_id' }] },
          view: { tables: { logs: { table: { from: table, timestamp: 'Timestamp' } } } },
        },
      })
    ).store({ dialect: clickhouseViewDialect });
    /** Returns whether the plan uses `WHERE false` and the row count for the route. */
    const countFor = async (id: string, params: Record<string, string>) => {
      const { invocation } = await store.resolveRouteView({ route: { id, params } });
      const db = engine();
      const instance = await db.discover(new ViewInstanceNode(invocation, null, TEST_NODE_HOST));
      const plan = db.plan(
        db.compileStatement(
          instance,
          clickhouseDialect.parseOrThrow(q.uncached, 'SELECT count() AS n FROM logs'),
        ),
        { closed: true },
      );
      const [row] = (await lastValueFrom(db.execute(plan))).toRecords();
      return { false: planSQL(plan).includes('WHERE false'), n: String(row?.n) };
    };
    expect({
      physical: await countFor('services/{ServiceName}', { ServiceName: 'web' }),
      lacking: await countFor('hosts/{HostName}', { HostName: 'node-a' }),
      scalar: await countFor('nodes/{HostName}', { HostName: 'node-a' }),
      virtual: await countFor('partitions/{PartitionId}', { PartitionId: 'all' }),
    }).toEqual({
      physical: { false: false, n: '2' },
      lacking: { false: true, n: '0' },
      scalar: { false: false, n: '1' },
      virtual: { false: false, n: '4' },
    });
    store.dispose();
  });

  it('compiles a scalar over the subscript that a declaration stores to the stored column, with the result of the subscript', async () => {
    const resources = '@frames/services/acceleration.resources.json';
    // The ledger records the stored column as installed for the declaration `pod`.
    const ledger = memoryResourceLedger(
      new Map([
        [
          table,
          {
            resources: [
              {
                column: {
                  source: table,
                  name: POD,
                  declaration: `${resources}#pod`,
                  frameId: 'services',
                  createdAtMs: 1,
                  retiredAtMs: null,
                  retainUntilMs: null,
                  materializedAtMs: 2,
                  expression: "ResourceAttributes['k8s.pod.name']",
                  type: 'LowCardinality(String)',
                },
              },
            ],
          },
        ],
      ]),
    );
    const store = (
      await createFrameFixture({
        '@frames/services/index.frame.json': {
          view: {
            tables: {
              logs: {
                table: {
                  from: table,
                  timestamp: 'Timestamp',
                  with: { Pod: "ResourceAttributes['k8s.pod.name']" },
                },
              },
            },
          },
        },
        [resources]: {
          resources: {
            pod: {
              enabled: true,
              column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
            },
          },
        },
      })
    ).store({ dialect: clickhouseViewDialect });
    const { invocation } = await store.resolveRouteView({ frame: { id: 'services', query: {} } });
    // The exporter's column, which the ledger does not record, serves the declaration of its expression.
    const read = async (reader: ResourceLedgerReader) => {
      const db = engine(reader);
      const instance = await db.discover(new ViewInstanceNode(invocation, null, TEST_NODE_HOST));
      const plan = db.plan(
        db.compileStatement(
          instance,
          clickhouseDialect.parseOrThrow(
            q.uncached,
            'SELECT Pod, count() AS n FROM logs GROUP BY Pod ORDER BY Pod',
          ),
        ),
        { closed: true },
      );
      const sql = planSQL(plan);
      const result = await lastValueFrom(db.execute(plan));
      return {
        stored: sql.includes(`\`${POD}\` AS Pod`),
        map: sql.includes("ResourceAttributes['k8s.pod.name']"),
        rows: result.toRecords().map(({ Pod, n }) => ({ Pod, n: String(n) })),
      };
    };
    const expected = await engine().query<{ Pod: string; n: string }>(
      `SELECT ResourceAttributes['k8s.pod.name'] AS Pod, count() AS n FROM ${table} GROUP BY Pod ORDER BY Pod`,
      { kind: 'panel', signal: NEVER_ABORT },
    );
    const stored = {
      stored: true,
      map: false,
      rows: expected.map(({ Pod, n }) => ({ Pod, n: String(n) })),
    };
    expect({ owned: await read(ledger), exporter: await read(NO_RESOURCE_LEDGER) }).toEqual({
      owned: stored,
      exporter: stored,
    });
    store.dispose();
  });
  it('reads the stored column of an expression that a level writes, with the rows of the map', async () => {
    const resources = '@frames/services/acceleration.resources.json';
    const pod = "ResourceAttributes['k8s.pod.name']";
    const level =
      `SELECT ${pod} AS pod, countIf(${pod} = 'web-1') AS web, count() AS n FROM logs ` +
      `WHERE ${pod} != '' GROUP BY pod HAVING n >= 1 ORDER BY pod`;
    /** The SQL and rows of {@link level} over a frame that declares the column when `declared`. */
    const read = async (declared: boolean) => {
      const store = (
        await createFrameFixture({
          '@frames/services/index.frame.json': {
            view: { tables: { logs: { table: { from: table, timestamp: 'Timestamp' } } } },
          },
          [resources]: {
            resources: declared
              ? { pod: { enabled: true, column: { table: 'logs', expression: pod } } }
              : {},
          },
        })
      ).store({ dialect: clickhouseViewDialect });
      const { invocation } = await store.resolveRouteView({ frame: { id: 'services', query: {} } });
      const db = engine();
      const instance = await db.discover(new ViewInstanceNode(invocation, null, TEST_NODE_HOST));
      const compiled = db.compileStatement(
        instance,
        clickhouseDialect.parseOrThrow(q.uncached, level),
      );
      const uses = compiled.resources.uses.length;
      const plan = db.plan(compiled, { closed: true });
      const sql = planSQL(plan);
      const result = await lastValueFrom(db.execute(plan));
      store.dispose();
      return {
        stored: sql.includes(`\`${POD}\``),
        map: sql.includes(pod),
        uses,
        rows: result
          .toRecords()
          .map(({ pod: name, web, n }) => ({ pod: name, web: String(web), n: String(n) })),
      };
    };
    const [stored, map] = await Promise.all([read(true), read(false)]);
    expect({ stored, map }).toEqual({
      stored: { stored: true, map: false, uses: 1, rows: map.rows },
      map: {
        stored: false,
        map: true,
        uses: 0,
        rows: [
          { pod: 'web-1', web: '2', n: '2' },
          { pod: 'web-2', web: '0', n: '1' },
        ],
      },
    });
  });
});
