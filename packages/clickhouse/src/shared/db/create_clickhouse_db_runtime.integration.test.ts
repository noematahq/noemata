import { lastValueFrom } from 'rxjs';
import { Type, type DataType, type Field } from '@uwdata/flechette';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { planSQL } from '@noemata/frames/shared/db/engine_plan.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { frameRuntime, type DBQueryContext } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { TIME_BUCKET, TIME_INTERVAL } from '@noemata/frames/shared/db/frame_runtime.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { unresolvedPageInstance } from '@noemata/frames/shared/document/page_instance_node.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

const testLogger = new ServerLoggerProvider().get();

const EMPTY_DOCUMENT = MergedDocument.fromText(frameDocumentKind, '{}', {
  path: '@frames/__empty__.frame.json',
  cached: testInterning.cached,
});

/**
 * Unix seconds for a UTC wall-clock instant. Inserting DateTime as a
 * naive `'YYYY-MM-DD HH:MM:SS'` string makes ClickHouse parse it in
 * the server's session timezone — docker runs UTC by default, but
 * the in-process chDB database picks up the host's TZ. Using epoch
 * seconds keeps the inserted timestamps unambiguous across backends.
 */
function utcSeconds(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
}

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const noopResolver = async (name: string): Promise<MergedDocument<'frame_definition'>> => {
  throw new Error(`Unexpected frame lookup: ${name}`);
};

async function createFrameRuntime(client: ClickHouseClientLike, view: ViewDefinition) {
  const compiled = await new FrameViews(noopResolver, clickhouseViewDialect).view(
    documentFromDefinition(frameDocumentKind, { view }, { path: '@frames/test.frame.json' }),
  );
  const engine = createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    querySettings: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: 'default',
    dispatch: createTestDispatch(client),
    connection: createTestConnection(),
    logger: testLogger,
    deployment: 'noemata',
    ledger: NO_RESOURCE_LEDGER,
  });
  return frameRuntime(
    engine,
    unresolvedPageInstance(
      {
        document: EMPTY_DOCUMENT,
        view: unroutedInstance(compiled.parameterize(UNSCOPED)),
        contextDocuments: [],
        route: null,
        stateKey: 'test',
      },
      TEST_NODE_HOST,
    ),
  );
}

type TestRuntime = Awaited<ReturnType<typeof createFrameRuntime>>;

/** A signal that never aborts — the raw engine calls here don't exercise cancellation. */
const NEVER_ABORT = new AbortController().signal;

/**
 * Compile a query against the view (applying any context) and execute it as
 * Arrow — the path `queryView` used to wrap before it was removed.
 */
function runView(runtime: TestRuntime, sql: string, context?: DBQueryContext) {
  return lastValueFrom(
    runtime.engine.execute(
      runtime.engine.plan(
        runtime.engine.compileStatement(runtime.frame.view, parsed(sql), context),
        { closed: true },
      ),
    ),
  );
}

describe('createClickHouseDBEngine', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup: string[] = [];

  beforeAll(async () => {
    client = createTestClient();
  });

  afterEach(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    tablesToCleanup.length = 0;
  });

  afterAll(async () => {
    await client.close();
  });

  async function createTable(name: string, schema: string): Promise<string> {
    const fullName = `${name}_${uniqueSuffix()}`;
    tablesToCleanup.push(fullName);
    await client.command({
      query: `CREATE TABLE ${fullName} (${schema}) ENGINE = MergeTree ORDER BY tuple()`,
    });
    return fullName;
  }

  async function insertRows(table: string, values: Record<string, unknown>[]): Promise<void> {
    await client.insert({ table, values, format: 'JSONEachRow' });
  }

  describe('db.plan', () => {
    it('prepends a WITH clause that mounts each table CTE and top-level scalar binding', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, Timestamp DateTime',
      );

      // A JOIN makes the query multi-table, so it is not CSE-collapsed: the table
      // CTE is kept, mounting `WITH "spans" AS (...)` with the per-row `Sev` scalar
      // embedded, alongside the top-level `DurationAvg` CSE. (A single-table query
      // instead lifts the scalars to CSEs and folds the WHERE, dropping the CTE —
      // covered by the unit tests.)
      const view: ViewDefinition = {
        tables: {
          [tableName]: {
            table: {
              timestamp: 'Timestamp',
              with: { Sev: 'ServiceName', DurationAvg: 'avg(Duration)' },
            },
          },
        },
      };

      const runtime = await createFrameRuntime(client, view);

      const sql = planSQL(
        runtime.engine.plan(
          runtime.engine.compileStatement(
            runtime.frame.view,
            parsed(`SELECT DurationAvg, Sev FROM ${tableName} INNER JOIN ext USING (id)`),
          ),
          { closed: true },
        ),
      );

      // The compiler emits `WITH <CSEs>, <CTEs> SELECT * FROM (<query>)`; each
      // table CTE reads its physical table by name.
      expect(sql).toContain('WITH');
      expect(sql).toContain(`${tableName} AS (SELECT *, ServiceName AS Sev FROM ${tableName})`);
      expect(sql).toContain('avg(Duration) AS DurationAvg');
      expect(sql).toContain(`SELECT DurationAvg, Sev FROM ${tableName} INNER JOIN ext USING (id)`);
    });
  });

  describe('view query execution', () => {
    it('executes a compiled query and returns a Table', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, Timestamp DateTime',
      );

      await insertRows(tableName, [
        { Duration: 100, ServiceName: 'web', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 0) },
        { Duration: 200, ServiceName: 'web', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 1) },
        { Duration: 300, ServiceName: 'api', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 2) },
      ]);

      const view: ViewDefinition = {
        tables: {
          [tableName]: {
            table: { timestamp: 'Timestamp', with: { DurationAvg: 'avg(Duration)' } },
          },
        },
      };

      const runtime = await createFrameRuntime(client, view);
      const table = await runView(runtime, `SELECT DurationAvg FROM ${tableName}`);

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(rows[0].DurationAvg).toBe(200);
    });

    it('applies timerange filter via context', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, Timestamp DateTime');

      await insertRows(tableName, [
        { Duration: 100, Timestamp: utcSeconds(2024, 1, 1) },
        { Duration: 200, Timestamp: utcSeconds(2024, 1, 2) },
        { Duration: 300, Timestamp: utcSeconds(2024, 1, 3) },
      ]);

      const view: ViewDefinition = {
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      };

      const runtime = await createFrameRuntime(client, view);

      const start = new Date('2024-01-01T12:00:00Z').getTime();
      const end = new Date('2024-01-02T12:00:00Z').getTime();

      const table = await runView(runtime, `SELECT Duration FROM ${tableName}`, {
        timerange: { start, end },
      });

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].Duration)).toBe(200);
    });

    it('applies where filter via context', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, Timestamp DateTime',
      );

      await insertRows(tableName, [
        { Duration: 100, ServiceName: 'web', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 0) },
        { Duration: 200, ServiceName: 'api', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 1) },
        { Duration: 300, ServiceName: 'web', Timestamp: utcSeconds(2024, 1, 1, 0, 0, 2) },
      ]);

      const view: ViewDefinition = {
        tables: {
          [tableName]: {
            table: { timestamp: 'Timestamp', with: { DurationAvg: 'avg(Duration)' } },
          },
        },
      };

      const runtime = await createFrameRuntime(client, view);

      const table = await runView(runtime, `SELECT DurationAvg FROM ${tableName}`, {
        filters: [{ expression: "ServiceName = 'web'" }],
      });

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(rows[0].DurationAvg).toBe(200);
    });

    it('injects bucket identifiers when timerange and resolution are set', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, Timestamp DateTime');

      await insertRows(tableName, [
        { Duration: 100, Timestamp: utcSeconds(2024, 1, 1, 0) },
        { Duration: 200, Timestamp: utcSeconds(2024, 1, 1, 1) },
        { Duration: 300, Timestamp: utcSeconds(2024, 1, 1, 2) },
        { Duration: 400, Timestamp: utcSeconds(2024, 1, 1, 3) },
      ]);

      const view: ViewDefinition = {
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      };

      const runtime = await createFrameRuntime(client, view);

      const start = new Date('2024-01-01T00:00:00Z').getTime();
      const end = new Date('2024-01-01T04:00:00Z').getTime();

      // The query compiler derives the width and the context carries it: a 4h
      // window at `low` snaps to 15-minute buckets.
      const table = await runView(
        runtime,
        `SELECT ${TIME_BUCKET} AS bucket, ${TIME_INTERVAL} AS interval, count() AS cnt FROM ${tableName} GROUP BY bucket`,
        { timerange: { start, end }, resolution: 'low', interval: { value: 15, unit: 'minutes' } },
      );

      const rows = [...table];
      expect(rows.length).toBeGreaterThan(0);
      expect(Number(rows[0].interval)).toBeGreaterThan(0);
    });

    it('returns a sparse bucket result when resolution + timerange are set (no server-side fill)', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, Timestamp DateTime');

      // Three sparse rows over a 4-hour window. The query compiler no
      // longer wraps with `WITH FILL` — we expect exactly one bucket
      // per distinct source bucket, in increasing order. Gap-filling
      // is the client's responsibility (see densify).
      await insertRows(tableName, [
        { Duration: 100, Timestamp: utcSeconds(2024, 1, 1, 0, 0) },
        { Duration: 200, Timestamp: utcSeconds(2024, 1, 1, 2, 0) },
        { Duration: 300, Timestamp: utcSeconds(2024, 1, 1, 3, 55) },
      ]);

      const view: ViewDefinition = {
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      };

      const runtime = await createFrameRuntime(client, view);

      const start = new Date('2024-01-01T00:00:00Z').getTime();
      const end = new Date('2024-01-01T04:00:00Z').getTime();

      const table = await runView(
        runtime,
        `SELECT ${TIME_BUCKET} AS bucket, count() AS cnt FROM ${tableName} GROUP BY bucket ORDER BY bucket`,
        { timerange: { start, end }, resolution: 'high', interval: { value: 5, unit: 'minutes' } },
      );

      const rows = [...table];

      // One row per source bucket — no gap-fill rows.
      expect(rows).toHaveLength(3);

      const buckets = rows.map((r) => Number(r.bucket));
      for (let i = 1; i < buckets.length; i++) {
        expect(buckets[i]).toBeGreaterThan(buckets[i - 1]);
      }

      const total = rows.reduce((acc, r) => acc + Number(r.cnt ?? 0), 0);
      expect(total).toBe(3);
    });

    it('does not wrap with WITH FILL when resolution is omitted', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, Timestamp DateTime');

      await insertRows(tableName, [
        { Duration: 100, Timestamp: utcSeconds(2024, 1, 1, 0) },
        { Duration: 200, Timestamp: utcSeconds(2024, 1, 1, 2) },
      ]);

      const view: ViewDefinition = {
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      };

      const runtime = await createFrameRuntime(client, view);

      const start = new Date('2024-01-01T00:00:00Z').getTime();
      const end = new Date('2024-01-01T04:00:00Z').getTime();

      const table = await runView(runtime, `SELECT count() AS cnt FROM ${tableName}`, {
        timerange: { start, end },
      });

      const rows = [...table];
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].cnt)).toBe(2);
    });
  });

  describe('engine.query', () => {
    it('executes a raw query without view compilation', async () => {
      const tableName = await createTable('raw_test', 'value UInt64');

      await insertRows(tableName, [{ value: 42 }]);

      const engine = createClickHouseDBEngine({
        inMemory: null,
        cache: null,
        querySettings: null,
        requestTimeoutSeconds: null,
        readOnlyLevel: 1,
        clusterName: 'default',
        dispatch: createTestDispatch(client),
        connection: createTestConnection(),
        logger: testLogger,
        deployment: 'noemata',
        ledger: NO_RESOURCE_LEDGER,
      });

      const rows = await engine.query<{ total: number }>(
        `SELECT sum(value) AS total FROM ${tableName}`,
        { kind: 'panel', signal: NEVER_ABORT },
      );

      expect(rows).toHaveLength(1);
      expect(Number(rows[0].total)).toBe(42);
    });

    it('sends a negative zero parameter with its sign through the engine', async () => {
      const engine = createClickHouseDBEngine({
        inMemory: null,
        cache: null,
        querySettings: null,
        requestTimeoutSeconds: null,
        readOnlyLevel: 1,
        clusterName: 'default',
        dispatch: createTestDispatch(client),
        connection: createTestConnection(),
        logger: testLogger,
        deployment: 'noemata',
        ledger: NO_RESOURCE_LEDGER,
      });
      // JSON rows write an infinity as null, so the values are read as text.
      const rows = await engine.query<{ negative: string; positive: string; list: string }>(
        {
          sql: 'SELECT toString(1 / {z:Float64}) AS negative, toString(1 / {p:Float64}) AS positive, toString(arrayMap(x -> 1 / x, {l:Array(Float64)})) AS list',
          parameters: { z: -0, p: 0, l: [1, -0] },
        },
        { kind: 'panel', signal: NEVER_ABORT },
      );
      expect(rows).toEqual([{ negative: '-inf', positive: 'inf', list: '[1,-inf]' }]);
      // Integer placeholders bind negative zero as 0.
      const unsigned = await engine.query<{ z: number }>(
        { sql: 'SELECT {z:UInt32} AS z', parameters: { z: -0 } },
        { kind: 'panel', signal: NEVER_ABORT },
      );
      expect(unsigned).toEqual([{ z: 0 }]);
    });

    it('reads a 64-bit column as an exact bigint, and a 32-bit one as a number', async () => {
      const tableName = await createTable('width_test', 'value UInt64');
      // Above 2^53, where a conversion to `number` would lose the value.
      await insertRows(tableName, [{ value: '9007199254740995' }]);

      const view: ViewDefinition = { tables: { [tableName]: { table: {} } } };
      const runtime = await createFrameRuntime(client, view);

      const table = await runView(
        runtime,
        `SELECT max(value) AS wide, toUInt32(count()) AS narrow FROM ${tableName}`,
      );

      expect(table.getChild('wide').toArray()[0]).toBe(9007199254740995n);
      expect(table.getChild('narrow').toArray()[0]).toBe(1);
    });

    it('reads LowCardinality strings, array elements and map keys through dictionaries', async () => {
      const tableName = await createTable(
        'low_cardinality_test',
        'service LowCardinality(String), events Array(LowCardinality(String)), attributes Map(LowCardinality(String), String)',
      );
      await insertRows(tableName, [
        { service: 'cart', events: ['added', 'removed'], attributes: { region: 'eu' } },
        { service: 'checkout', events: ['added'], attributes: { region: 'us', tier: 'gold' } },
      ]);

      const view: ViewDefinition = { tables: { [tableName]: { table: {} } } };
      const runtime = await createFrameRuntime(client, view);
      const table = await runView(
        runtime,
        `SELECT service, events, attributes FROM ${tableName} ORDER BY service`,
      );

      const typeName = (type: DataType): string => {
        const children = 'children' in type ? (type.children as Field[]) : [];
        const name = Object.keys(Type).find(
          (key) => Type[key as keyof typeof Type] === type.typeId,
        );
        if (type.typeId === Type.Dictionary) {
          return `${name}<${typeName(type.dictionary)}>`;
        }
        return children.length === 0
          ? name!
          : `${name}<${children.map((child) => typeName(child.type)).join(', ')}>`;
      };
      expect(table.toArrow().schema.fields.map((field) => typeName(field.type))).toEqual([
        'Dictionary<Utf8>',
        'List<Dictionary<Utf8>>',
        'Map<Struct<Dictionary<Utf8>, Utf8>>',
      ]);
      expect(table.toRecords()).toEqual([
        { service: 'cart', events: ['added', 'removed'], attributes: [['region', 'eu']] },
        {
          service: 'checkout',
          events: ['added'],
          attributes: [
            ['region', 'us'],
            ['tier', 'gold'],
          ],
        },
      ]);
    });
  });

  describe('autocomplete', () => {
    it('lists columns from tables', async () => {
      const tableName = await createTable('auto_test', 'id UInt64, name String, value Float64');

      const view: ViewDefinition = {
        tables: { [tableName]: { table: {} } },
      };

      const runtime = await createFrameRuntime(client, view);

      const columns = await runtime.engine.metadata(runtime.frame.view).columns({
        field: '',
        signal: AbortSignal.timeout(5000),
      });

      const names = columns.map((c) => c.name);
      expect(names).toContain('id');
      expect(names).toContain('name');
      expect(names).toContain('value');
    });

    it('filters columns by prefix', async () => {
      const tableName = await createTable(
        'auto_prefix',
        'id UInt64, name String, namespace String',
      );

      const view: ViewDefinition = {
        tables: { [tableName]: { table: {} } },
      };

      const runtime = await createFrameRuntime(client, view);

      const columns = await runtime.engine.metadata(runtime.frame.view).columns({
        field: 'na',
        signal: AbortSignal.timeout(5000),
      });

      const names = columns.map((c) => c.name);
      expect(names).toContain('name');
      expect(names).toContain('namespace');
      expect(names).not.toContain('id');
    });

    it('merges columns from tables with different schemas', async () => {
      const spans = await createTable(
        'spans',
        'TraceId String, Duration UInt64, ServiceName String',
      );
      const logs = await createTable('logs', 'TraceId String, Body String, SeverityText String');

      const view: ViewDefinition = {
        tables: { [spans]: { table: {} }, [logs]: { table: {} } },
      };

      const runtime = await createFrameRuntime(client, view);

      const columns = await runtime.engine.metadata(runtime.frame.view).columns({
        field: '',
        signal: AbortSignal.timeout(5000),
      });

      const names = columns.map((c) => c.name);

      expect(names).toContain('TraceId');
      expect(names).toContain('Duration');
      expect(names).toContain('ServiceName');
      expect(names).toContain('Body');
      expect(names).toContain('SeverityText');
    });

    it('suggests values for a shared column across diverging tables', async () => {
      const spans = await createTable('spans', 'ServiceName String, Duration UInt64');
      const logs = await createTable('logs', 'ServiceName String, Body String');

      await insertRows(spans, [{ ServiceName: 'web', Duration: 100 }]);
      await insertRows(logs, [{ ServiceName: 'api', Body: 'hello' }]);

      const view: ViewDefinition = {
        tables: { [spans]: { table: {} }, [logs]: { table: {} } },
      };

      const runtime = await createFrameRuntime(client, view);

      const values = await runtime.engine.metadata(runtime.frame.view).values({
        field: 'ServiceName',
        value: '',
        signal: AbortSignal.timeout(5000),
      });

      const vals = values.map((v) => v.value);
      expect(vals).toContain('web');
      expect(vals).toContain('api');
    });

    it('suggests values for a column', async () => {
      const tableName = await createTable('auto_values', 'status String, value UInt64');

      await insertRows(tableName, [
        { status: 'ok', value: 1 },
        { status: 'error', value: 2 },
        { status: 'ok', value: 3 },
      ]);

      const view: ViewDefinition = {
        tables: { [tableName]: { table: {} } },
      };

      const runtime = await createFrameRuntime(client, view);

      const values = await runtime.engine.metadata(runtime.frame.view).values({
        field: 'status',
        value: '',
        signal: AbortSignal.timeout(5000),
      });

      const vals = values.map((v) => v.value);
      expect(vals).toContain('ok');
      expect(vals).toContain('error');
    });
  });
});
