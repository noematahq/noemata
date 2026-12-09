import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { UndeclaredColumnError } from '@noemata/sql/compile/compile_errors.ts';
import { renderCompiledQuery } from '@noemata/sql/compile/compiled_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import type { DeclaredTable } from '@noemata/frames/shared/view/model/declared_table.ts';
import type { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import {
  NO_HOSTED_RESOURCES,
  resolveViewNode,
} from '@noemata/frames/shared/view/resolve/resolve_view_node.ts';
import { FrameViews } from '@noemata/frames/shared/testing/frame_views.ts';
import { TEST_NODE_HOST } from '@noemata/frames/shared/testing/test_node_host.ts';
import { UNSCOPED } from '@noemata/frames/shared/view/model/view_scope.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { createViewMetadata } from '@noemata/frames/shared/db/create_view_metadata.ts';
import { createTableColumnProbe } from '@noemata/frames/shared/db/table_column_probe.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import {
  createTestClient,
  createTestConnection,
  createTestDispatch,
} from '../testing/test_client.ts';
import { CLICKHOUSE_COMPILER } from '../testing/clickhouse_compiler_driver.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';
import { createClickHouseDBEngine } from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';
import { clickhouseViewDialect } from './query_compiler/lower_measures.ts';

const testLogger = new ServerLoggerProvider().get();

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const noopResolver = async (name: string) => {
  throw new Error(`Unexpected frame lookup: ${name}`);
};

describe('createViewMetadata over ClickHouse', () => {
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

  async function insertRows(table: string, rows: Record<string, unknown>[]): Promise<void> {
    await client.insert({ table, values: rows, format: 'JSONEachRow' });
  }

  /** The adapter plus the engine and view instance behind it, for a test that needs all three. */
  function createAdapter(compiled: ViewNode, valueTimeoutMs?: number) {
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
    const instance = unroutedInstance(compiled.parameterize(UNSCOPED));
    return {
      engine,
      instance,
      autocomplete: createViewMetadata({
        engine,
        driver: clickhouseSQLDriver,
        compiler: CLICKHOUSE_COMPILER,
        instance,
        logger: testLogger,
        valueTimeoutMs,
        tableColumns: createTableColumnProbe(clickhouseSQLDriver, engine.query),
      }),
    };
  }

  function createAutocomplete(compiled: ViewNode, valueTimeoutMs?: number) {
    return createAdapter(compiled, valueTimeoutMs).autocomplete;
  }

  function createFrameDocument(view: ViewDefinition) {
    return documentFromDefinition(
      frameDocumentKind,
      {
        view,
      },
      { path: '@frames/test.frame.json' },
    );
  }

  async function createCompiledView(view: ViewDefinition) {
    const compiled = await new FrameViews(noopResolver, clickhouseViewDialect).view(
      createFrameDocument(view),
    );

    return compiled;
  }

  describe('columns', () => {
    it('returns columns for a single table', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, Timestamp DateTime',
      );

      const doc = createFrameDocument({
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      });
      const compiled = await new FrameViews(noopResolver, clickhouseViewDialect).view(doc);
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('Duration');
      expect(names).toContain('ServiceName');
      expect(names).toContain('Timestamp');
    });

    it("carries each column's ClickHouse type, which the editor shows as the suggestion detail", async () => {
      // `build_suggestions` maps this straight onto `detail`, and value
      // completion reads it to skip Array/Tuple/Map columns and to quote
      // correctly — so the type is a contract, not decoration. A view scalar's
      // type comes from the projection, which is why this path DESCRIBEs the
      // whole thing rather than the bare table `columnNames` probes.
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName LowCardinality(String), Tags Array(String)',
      );
      const compiled = await createCompiledView({
        tables: { [tableName]: { table: { with: { Slow: 'Duration > 1000' } } } },
      });
      const ac = createAutocomplete(compiled);

      const cols = await ac.columns({ field: '', signal: AbortSignal.timeout(5000) });
      const byName = Object.fromEntries(cols.map((c) => [c.name, c.type]));

      expect(byName).toMatchObject({
        Duration: 'UInt64',
        ServiceName: 'LowCardinality(String)',
        Tags: 'Array(String)',
        Slow: expect.stringContaining('UInt8'),
      });
    });

    it('filters columns by prefix', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, StatusCode UInt32',
      );

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: 'S', signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('ServiceName');
      expect(names).toContain('StatusCode');
      expect(names).not.toContain('Duration');
    });

    it('deduplicates columns from multiple tables', async () => {
      const spansTable = await createTable('spans', 'Duration UInt64, Timestamp DateTime');
      const logsTable = await createTable('logs', 'Body String, Timestamp DateTime');

      const compiled = await createCompiledView({
        tables: {
          [spansTable]: { table: { timestamp: 'Timestamp' } },
          [logsTable]: { table: { timestamp: 'Timestamp' } },
        },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', signal });
      const names = cols.map((c) => c.name);

      // Timestamp appears in both tables but should only appear once
      expect(names.filter((n) => n === 'Timestamp')).toHaveLength(1);
      expect(names).toContain('Duration');
      expect(names).toContain('Body');
    });

    it('includes CSE columns when using query', async () => {
      const tableName = await createTable(
        'spans',
        'Duration UInt64, ServiceName String, Timestamp DateTime',
      );

      const compiled = await createCompiledView({
        tables: {
          [tableName]: {
            table: { timestamp: 'Timestamp', with: { AvgDuration: 'avg(Duration)' } },
          },
        },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      // With a query, CSEs (compiled via WITH) are visible in the output schema
      const cols = await ac.columns({
        field: '',
        query: `SELECT AvgDuration FROM ${tableName}`,
        signal,
      });
      const names = cols.map((c) => c.name);
      expect(names).toContain('AvgDuration');
    });

    it('returns only a subset of tables when tables option is set', async () => {
      const spansTable = await createTable('spans', 'Duration UInt64');
      const logsTable = await createTable('logs', 'Body String');

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [logsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', tables: [spansTable], signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('Duration');
      expect(names).not.toContain('Body');
    });

    it('resolves columns from a subquery', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, ServiceName String');

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({
        field: '',
        query: `SELECT ServiceName, count() AS cnt FROM ${tableName} GROUP BY ServiceName`,
        signal,
      });
      const names = cols.map((c) => c.name);

      expect(names).toContain('ServiceName');
      expect(names).toContain('cnt');
      // Duration is not selected, so should not appear
      expect(names).not.toContain('Duration');
    });

    it('handles column type conflicts across tables (first type wins)', async () => {
      const tableA = await createTable('table_a', 'Score UInt64, Name String');
      const tableB = await createTable('table_b', 'Score Float64, Name LowCardinality(String)');

      const compiled = await createCompiledView({
        tables: { [tableA]: { table: {} }, [tableB]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', signal });
      const names = cols.map((c) => c.name);

      // Both columns present but deduplicated
      expect(names.filter((n) => n === 'Score')).toHaveLength(1);
      expect(names.filter((n) => n === 'Name')).toHaveLength(1);

      // First table's type wins
      const score = cols.find((c) => c.name === 'Score')!;
      expect(score.type).toBe('UInt64');
    });

    it('columns from multi-table view with given query', async () => {
      const spansTable = await createTable('spans', 'Duration UInt64, ServiceName String');
      const logsTable = await createTable('logs', 'Body String, SeverityNumber UInt32');

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [logsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      // Query only references the spans table
      const cols = await ac.columns({
        field: '',
        query: `SELECT ServiceName, Duration FROM ${spansTable}`,
        signal,
      });
      const names = cols.map((c) => c.name);

      expect(names).toContain('ServiceName');
      expect(names).toContain('Duration');
      expect(names).not.toContain('Body');
    });
  });

  describe('values', () => {
    it('returns distinct values for a column', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      await insertRows(tableName, [
        { ServiceName: 'web' },
        { ServiceName: 'api' },
        { ServiceName: 'web' },
        { ServiceName: 'worker' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: '', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web');
      expect(vals).toContain('api');
      expect(vals).toContain('worker');
      // No duplicates
      expect(vals).toHaveLength(new Set(vals).size);
    });

    it('filters values by prefix', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      await insertRows(tableName, [
        { ServiceName: 'web-frontend' },
        { ServiceName: 'web-backend' },
        { ServiceName: 'worker' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: 'web', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web-frontend');
      expect(vals).toContain('web-backend');
      expect(vals).not.toContain('worker');
    });

    it('matches a mid-string value when match is "substring"', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      await insertRows(tableName, [
        { ServiceName: 'opbeans-shipping' },
        { ServiceName: 'checkout' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);

      // The default prefix mode can't reach a mid-string value...
      const prefixVals = (await ac.values({ field: 'ServiceName', value: 'shipping', signal })).map(
        (v) => v.value,
      );
      expect(prefixVals).not.toContain('opbeans-shipping');

      // ...substring mode surfaces it.
      const substringVals = (
        await ac.values({ field: 'ServiceName', value: 'shipping', match: 'substring', signal })
      ).map((v) => v.value);
      expect(substringVals).toContain('opbeans-shipping');
      expect(substringVals).not.toContain('checkout');
    });

    it('bounds values to a timerange when the table declares a timestamp', async () => {
      const tableName = await createTable(
        'spans',
        // Pin the column timezone so the inserted wall-clock strings parse as
        // UTC instants, matching the UTC bounds below regardless of server tz.
        "ServiceName String, Timestamp DateTime64(3, 'UTC')",
      );

      await insertRows(tableName, [
        { ServiceName: 'recent', Timestamp: '2024-01-01 00:00:30.000' },
        { ServiceName: 'ancient', Timestamp: '2020-01-01 00:00:00.000' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: { timestamp: 'Timestamp' } } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const timerange = {
        start: Date.parse('2024-01-01T00:00:00Z'),
        end: Date.parse('2024-01-01T00:01:00Z'),
      };
      const vals = (await ac.values({ field: 'ServiceName', value: '', timerange, signal })).map(
        (v) => v.value,
      );

      expect(vals).toContain('recent');
      expect(vals).not.toContain('ancient');
    });

    it('ignores the timerange for a table without a timestamp expression', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      await insertRows(tableName, [{ ServiceName: 'a' }, { ServiceName: 'b' }]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const timerange = {
        start: Date.parse('2024-01-01T00:00:00Z'),
        end: Date.parse('2024-01-01T00:01:00Z'),
      };
      const vals = (await ac.values({ field: 'ServiceName', value: '', timerange, signal })).map(
        (v) => v.value,
      );

      expect(vals.sort()).toEqual(['a', 'b']);
    });

    it('multi-field: returns distinct tuples of the requested columns', async () => {
      const tableName = await createTable('spans', 'ServiceName String, PodName String');

      await insertRows(tableName, [
        { ServiceName: 'web', PodName: 'web-0' },
        { ServiceName: 'web', PodName: 'web-0' },
        { ServiceName: 'api', PodName: 'api-0' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const tuples = await ac.values({ fields: ['ServiceName', 'PodName'], value: '', signal });

      expect(tuples).toEqual([
        { ServiceName: 'api', PodName: 'api-0' },
        { ServiceName: 'web', PodName: 'web-0' },
      ]);
    });

    it('multi-field: prefix matches when ANY column starts with the value (OR)', async () => {
      const tableName = await createTable('spans', 'ServiceName String, PodName String');

      await insertRows(tableName, [
        // First row matches on ServiceName only, second on PodName only —
        // neither matches on both, so AND semantics would drop both.
        { ServiceName: 'web', PodName: 'api-0' },
        { ServiceName: 'db', PodName: 'web-1' },
        { ServiceName: 'cache', PodName: 'cache-0' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const tuples = await ac.values({ fields: ['ServiceName', 'PodName'], value: 'web', signal });

      expect(tuples).toEqual([
        { ServiceName: 'db', PodName: 'web-1' },
        { ServiceName: 'web', PodName: 'api-0' },
      ]);
    });

    it('multi-field: keeps rows with the `equals` values, on tables carrying those columns', async () => {
      const podsTable = await createTable('pods', 'Namespace String, PodName String');
      // A table that carries the requested field but not the `equals` column,
      // as the detections table is to a Kubernetes pod view.
      const eventsTable = await createTable('events', 'PodName String');

      await insertRows(podsTable, [
        { Namespace: 'default', PodName: 'web-0' },
        { Namespace: 'shop', PodName: 'cart-0' },
        { Namespace: 'shop', PodName: 'accounting-0' },
      ]);
      await insertRows(eventsTable, [{ PodName: 'agent-0' }]);

      const compiled = await createCompiledView({
        tables: { [podsTable]: { table: {} }, [eventsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const all = await ac.values({
        fields: ['PodName'],
        value: '',
        equals: { Namespace: 'shop' },
        signal,
      });
      const first = await ac.values({
        fields: ['PodName'],
        value: '',
        equals: { Namespace: 'shop' },
        limit: 1,
        signal,
      });

      expect({ all, first: first.length }).toEqual({
        all: [{ PodName: 'accounting-0' }, { PodName: 'cart-0' }],
        first: 1,
      });
    });

    it('multi-field: excludes rows with configured values', async () => {
      const tableName = await createTable('spans', 'ServiceName String, PodName String');

      await insertRows(tableName, [
        { ServiceName: 'ad', PodName: 'ad-0' },
        { ServiceName: 'cart', PodName: 'cart-0' },
        { ServiceName: 'checkout', PodName: 'checkout-0' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const tuples = await ac.values({
        fields: ['ServiceName', 'PodName'],
        value: '',
        excludes: { ServiceName: ['ad', 'checkout'] },
        signal,
      });

      expect(tuples).toEqual([{ ServiceName: 'cart', PodName: 'cart-0' }]);
    });

    it('returns empty for unknown field', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: '', value: '', signal });
      expect(values).toEqual([]);
    });

    it('uses compiled query when provided', async () => {
      const tableName = await createTable('spans', 'Duration UInt64, ServiceName String');

      await insertRows(tableName, [
        { Duration: 100, ServiceName: 'web' },
        { Duration: 200, ServiceName: 'api' },
        { Duration: 300, ServiceName: 'web' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      // Use a query that filters to only Duration > 150
      const values = await ac.values({
        field: 'ServiceName',
        value: '',
        query: `SELECT * FROM ${tableName} WHERE Duration > 150`,
        signal,
      });
      const vals = values.map((v) => v.value);

      // Only 'api' and 'web' have Duration > 150
      expect(vals).toContain('api');
      expect(vals).toContain('web');
    });

    it('combines values from multiple tables', async () => {
      const spansTable = await createTable('spans', 'ServiceName String');
      const logsTable = await createTable('logs', 'ServiceName String');

      await insertRows(spansTable, [{ ServiceName: 'web' }]);
      await insertRows(logsTable, [{ ServiceName: 'worker' }]);

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [logsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: '', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web');
      expect(vals).toContain('worker');
    });

    it('returns partial results on timeout using sleepEachRow', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      // Insert enough rows to trigger the timeout
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        ServiceName: `service_${String(i).padStart(4, '0')}`,
      }));
      await insertRows(tableName, rows);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });

      // Use a tiny timeout (10ms) to force a timeout_overflow_mode=break
      const ac = createAutocomplete(compiled, 10);

      const signal = AbortSignal.timeout(5000);
      // This query artificially slows down with sleepEachRow. With 1000
      // distinct rows and 0.0001 seconds sleep per row, it takes ~100ms
      // total — well above our 10ms timeout.
      const values = await ac.values({
        field: 'ServiceName',
        value: '',
        query: `SELECT sleepEachRow(0.0001) AS _sleep, * FROM ${tableName}`,
        signal,
      });

      // We should get some results (partial) but not all 1000
      expect(values.length).toBeGreaterThan(0);
      expect(values.length).toBeLessThan(1000);
    });

    it('values from multi-table view with given query', async () => {
      const spansTable = await createTable('spans', 'Duration UInt64, ServiceName String');
      const logsTable = await createTable('logs', 'ServiceName String, Body String');

      await insertRows(spansTable, [
        { Duration: 100, ServiceName: 'web' },
        { Duration: 200, ServiceName: 'api' },
      ]);
      await insertRows(logsTable, [{ ServiceName: 'worker', Body: 'hello' }]);

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [logsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      // Query only the spans table — should only see span values
      const values = await ac.values({
        field: 'ServiceName',
        value: '',
        query: `SELECT * FROM ${spansTable}`,
        signal,
      });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web');
      expect(vals).toContain('api');
      expect(vals).not.toContain('worker');
    });
  });

  describe('missing-table tolerance', () => {
    it('values: skips a non-existent table and returns rows from surviving ones', async () => {
      const spansTable = await createTable('spans', 'ServiceName String');
      await insertRows(spansTable, [{ ServiceName: 'web' }, { ServiceName: 'api' }]);

      const compiled = await createCompiledView({
        tables: {
          [spansTable]: { table: {} },
          [`does_not_exist_${uniqueSuffix()}`]: { table: {} },
        },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: '', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web');
      expect(vals).toContain('api');
    });

    it('columns: skips a non-existent table and returns columns from surviving ones', async () => {
      const spansTable = await createTable('spans', 'Duration UInt64, ServiceName String');

      const compiled = await createCompiledView({
        tables: {
          [spansTable]: { table: {} },
          [`does_not_exist_${uniqueSuffix()}`]: { table: {} },
        },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('Duration');
      expect(names).toContain('ServiceName');
    });

    it('values: deduplicates values that appear in multiple tables', async () => {
      const spansTable = await createTable('spans', 'ServiceName String');
      const logsTable = await createTable('logs', 'ServiceName String');

      await insertRows(spansTable, [{ ServiceName: 'web' }, { ServiceName: 'api' }]);
      await insertRows(logsTable, [{ ServiceName: 'web' }, { ServiceName: 'worker' }]);

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [logsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: '', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toEqual(['api', 'web', 'worker']);
    });

    it('values: queries only the tables whose schema carries the field', async () => {
      const spansTable = await createTable('spans', 'ServiceName String');
      // A second table without `ServiceName`, as `system.parts` is to a
      // combined OTel view: querying it would throw UNKNOWN_IDENTIFIER.
      const partsTable = await createTable('parts', 'PartName String');

      await insertRows(spansTable, [{ ServiceName: 'web' }]);
      await insertRows(partsTable, [{ PartName: 'all_1_1_0' }]);

      const compiled = await createCompiledView({
        tables: { [spansTable]: { table: {} }, [partsTable]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: '', signal });

      expect(values.map((v) => v.value)).toEqual(['web']);
    });

    it('values: returns no values for a field no table carries', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      await expect(
        ac.values({ field: 'DefinitelyNotAColumn', value: '', signal }),
      ).resolves.toEqual([]);
    });

    it('values: propagates non-UNKNOWN_TABLE errors from a table it does query', async () => {
      const tableName = await createTable('spans', 'ServiceName String');

      // The view declares the scalar, so the table is a carrier and the value
      // query runs — and surfaces the real error rather than swallowing it.
      const compiled = await createCompiledView({
        tables: { [tableName]: { table: { with: { Broken: 'DefinitelyNotAColumn' } } } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      await expect(ac.values({ field: 'Broken', value: '', signal })).rejects.toThrow();
    });
  });

  describe('a scalar that does not compile', () => {
    async function brokenScalarView() {
      const tableName = await createTable('spans', 'ServiceName String');
      const compiled = await createCompiledView({
        tables: { [tableName]: { table: { with: { Broken: 'DefinitelyNotAColumn' } } } },
      });
      return { tableName, autocomplete: createAutocomplete(compiled) };
    }

    it('is what check is for — it rejects, naming the column', async () => {
      const { tableName, autocomplete } = await brokenScalarView();

      await expect(
        autocomplete.check(tableName, { signal: AbortSignal.timeout(5000) }),
      ).rejects.toThrow(/DefinitelyNotAColumn/);
    });

    it('does not take the whole table down for columnNames', async () => {
      // The old probe DESCRIBEd the whole projection, so one bad scalar dropped
      // the table from every filter affordance — silently unscoping filters on
      // the columns that were fine. Now only the query that actually reads the
      // broken scalar fails, which is the failure the author can see.
      const { tableName, autocomplete } = await brokenScalarView();

      await expect(
        autocomplete.columnNames(tableName, { signal: AbortSignal.timeout(5000) }),
      ).resolves.toEqual(new Set(['ServiceName', 'Broken']));
    });
  });

  describe('case-insensitive prefix matching', () => {
    it('columns: matches `service` against PascalCase `ServiceName`', async () => {
      const tableName = await createTable(
        'spans',
        'ServiceName String, StatusCode UInt16, Duration UInt64',
      );

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: 'service', signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('ServiceName');
      expect(names).not.toContain('Duration');
    });

    it('values: matches `WEB` against lowercase row value `web`', async () => {
      const tableName = await createTable('spans', 'ServiceName String');
      await insertRows(tableName, [
        { ServiceName: 'web' },
        { ServiceName: 'WORKER' },
        { ServiceName: 'api' },
      ]);

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const values = await ac.values({ field: 'ServiceName', value: 'WEB', signal });
      const vals = values.map((v) => v.value);

      expect(vals).toContain('web');
      expect(vals).not.toContain('api');
    });
  });

  describe('quoted/identifier-bound table names', () => {
    it('columns: works for table names that need quoting (e.g. starting with digit)', async () => {
      // Table name starting with a digit isn't a valid bare identifier
      // and must be sent via the {table:Identifier} parameter binding.
      // Pre-fix this path used raw `SELECT * FROM ${t}` interpolation.
      const tableName = await createTable('1_spans', 'Duration UInt64, ServiceName String');

      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const cols = await ac.columns({ field: '', signal });
      const names = cols.map((c) => c.name);

      expect(names).toContain('Duration');
      expect(names).toContain('ServiceName');
    });
  });

  describe('AbortSignal forwarding to engine.query', () => {
    it('columns: aborting the signal cancels the in-flight request', async () => {
      const tableName = await createTable('spans', 'Duration UInt64');
      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const controller = new AbortController();
      const promise = ac.columns({ field: '', signal: controller.signal });
      // Abort synchronously; if signal is not threaded into engine.query,
      // the call still completes successfully and the assertion fails.
      controller.abort();
      await expect(promise).rejects.toThrow();
    });

    it('values: aborting the signal cancels the in-flight request', async () => {
      const tableName = await createTable('spans', 'ServiceName String');
      await insertRows(tableName, [{ ServiceName: 'web' }]);
      const compiled = await createCompiledView({
        tables: { [tableName]: { table: {} } },
      });
      const ac = createAutocomplete(compiled);

      const controller = new AbortController();
      const promise = ac.values({ field: 'ServiceName', value: '', signal: controller.signal });
      controller.abort();
      await expect(promise).rejects.toThrow();
    });
  });
  describe('derived tables', () => {
    /**
     * `logs` (all rows) → `events` (scoped, adds `EventName`) → `api_requests`.
     * The row counts differ per level, which is what makes the collapse
     * observable: a lookup answered by the wrong level returns the wrong values.
     */
    async function derivedView() {
      const tableName = await createTable(
        'otel_logs',
        'ServiceName String, ScopeName String, Body String',
      );
      await insertRows(tableName, [
        { ServiceName: 'claude-code', ScopeName: 'events', Body: 'a' },
        { ServiceName: 'claude-code', ScopeName: 'transcript', Body: 'b' },
      ]);
      return createCompiledView({
        tables: {
          logs: { table: { from: tableName, with: { Kind: 'ScopeName' } } },
          events: {
            table: {
              from: 'logs',
              where: "ScopeName = 'events'",
              with: { EventName: "concat('e:', Body)" },
            },
          },
        },
      });
    }

    it('answers a value lookup from the shallowest carrier, not each descendant', async () => {
      const ac = createAutocomplete(await derivedView());

      // `Kind` is inherited by `events`, so both tables carry it. Collapsing to
      // `logs` surfaces `transcript` — a row `events` filters out. Without the
      // collapse this would also scan `events` for the same (subset) values.
      const values = await ac.values({
        field: 'Kind',
        value: '',
        signal: new AbortController().signal,
      });
      expect(values.map((row) => row.value).sort()).toEqual(['events', 'transcript']);
    });

    it('still scopes a lookup to the derived table when only it carries the field', async () => {
      const ac = createAutocomplete(await derivedView());

      const values = await ac.values({
        field: 'EventName',
        value: '',
        signal: new AbortController().signal,
      });
      expect(values.map((row) => row.value)).toEqual(['e:a']);
    });

    it('does not collapse an explicitly scoped lookup', async () => {
      const ac = createAutocomplete(await derivedView());

      const values = await ac.values({
        field: 'Kind',
        value: '',
        tables: ['events'],
        signal: new AbortController().signal,
      });
      expect(values.map((row) => row.value)).toEqual(['events']);
    });

    it('unions columns from the deepest alias, keeping derived-only scalars', async () => {
      const ac = createAutocomplete(await derivedView());

      const columns = await ac.columns({ field: '', signal: new AbortController().signal });
      const names = columns.map((column) => column.name);
      expect(names).toContain('EventName');
      expect(names).toContain('Kind');
      expect(names).toContain('ServiceName');
    });

    it('intersects columns to the shallowest alias, so a derived table cannot narrow it', async () => {
      const ac = createAutocomplete(await derivedView());

      const columns = await ac.columns({
        field: '',
        mode: 'intersection',
        signal: new AbortController().signal,
      });
      const names = columns.map((column) => column.name);
      // Everything `logs` exposes survives — the property `@block/search` and
      // `useViewTableColumns` rely on.
      expect(names).toContain('Kind');
      expect(names).toContain('ServiceName');
      // `EventName` exists only on `events`, so it is not common to all tables.
      expect(names).not.toContain('EventName');
    });
  });
  describe('columnNames', () => {
    /**
     * A table with every shape the decomposition has to get right: a hidden
     * (MATERIALIZED) column, a Map column a scalar reads through, a scalar that
     * shadows a physical column, an aggregate, and an alias renaming the table.
     */
    async function shadowedView() {
      const tableName = await createTable(
        'logs',
        [
          'Timestamp DateTime64(9)',
          'EventName String',
          'LogAttributes Map(String, String)',
          'Hidden UInt8 MATERIALIZED 1',
        ].join(', '),
      );
      return {
        tableName,
        compiled: await createCompiledView({
          tables: {
            logs: {
              table: {
                from: tableName,
                timestamp: 'Timestamp',
                with: {
                  // Shadows the physical column of the same name.
                  EventName: "coalesce(nullif(EventName, ''), LogAttributes['event.name'])",
                  Service: "LogAttributes['service.name']",
                  Total: 'count()',
                },
              },
            },
          },
        }),
      };
    }

    it('resolves the same names as a DESCRIBE of the whole projection', async () => {
      const { compiled } = await shadowedView();
      const { autocomplete, engine, instance } = createAdapter(compiled);

      const expanded = CLICKHOUSE_COMPILER.compileTableSchema(instance, 'logs');
      const described = await engine.query<{ name: string }>(
        { sql: `DESCRIBE (${expanded.sql})`, parameters: expanded.parameters },
        {
          kind: 'schema',
          signal: new AbortController().signal,
          allColumns: true,
        },
      );

      const names = await autocomplete.columnNames('logs', {
        signal: new AbortController().signal,
      });
      // A scalar shadowing a physical column makes ClickHouse qualify the `*`
      // one (`<table>.EventName`). That qualified spelling is the one documented
      // divergence, and no caller ever asks for a field by it.
      expect([...names].sort()).toEqual(
        described
          .map((row) => row.name)
          .filter((name) => !name.includes('.'))
          .sort(),
      );
      expect(names.has('Hidden')).toBe(true);
      expect(names.has('Service')).toBe(true);
      // Aggregates are in neither half: no `WHERE` can reference one.
      expect(names.has('Total')).toBe(false);
    });

    it('matches DESCRIBE for physical and selector-projected schemas', async () => {
      const table = await createTable(
        'schema_projection',
        `
        hostname String,
        event_time DateTime,
        ProfileEvent_Read UInt64,
        CurrentMetric_Memory UInt64,
        ignored String,
        input_only String EPHEMERAL,
        derived String MATERIALIZED upper(hostname),
        alias String ALIAS lower(hostname)
      `,
      );
      const compiled = await createCompiledView({
        tables: { metrics: { table: { from: table } } },
      });
      const { engine } = createAdapter(compiled);
      const probe = createTableColumnProbe(clickhouseSQLDriver, engine.query);
      const caller = new AbortController();
      try {
        const projections = [
          `SELECT * FROM ${table}`,
          `SELECT hostname, event_time, COLUMNS('^(ProfileEvent_|CurrentMetric_)') FROM ${table}`,
          `SELECT hostname AS host, alias, derived FROM ${table}`,
          `SELECT upper(hostname) AS host FROM ${table}`,
        ];
        await Promise.all(
          projections.map(async (sql) => {
            const relation = clickhouseSQLDriver.queryDialect.parseOrRaw(q.uncached, sql);
            if (!(relation.kind === 'select')) {
              throw new Error('Expected a SELECT');
            }
            const [names, described] = await Promise.all([
              probe.columns({ table, relation }, caller.signal),
              engine.query<{ name: string }>(
                { sql: `DESCRIBE (SELECT * FROM (${sql}))`, parameters: {} },
                {
                  kind: 'schema',
                  signal: caller.signal,
                  allColumns: true,
                },
              ),
            ]);
            expect([...names].sort()).toEqual(described.map(({ name }) => name).sort());
          }),
        );
      } finally {
        caller.abort();
      }
    });

    it('answers two aliases of one table identically — what makes sharing a probe sound', async () => {
      const tableName = await createTable('spans', 'Timestamp DateTime64(9), Duration UInt64');
      const compiled = await createCompiledView({
        tables: {
          fast: { table: { from: tableName, timestamp: 'Timestamp', where: 'Duration < 100' } },
          slow: { table: { from: tableName, timestamp: 'Timestamp', where: 'Duration > 100' } },
        },
      });
      const ac = createAutocomplete(compiled);

      const signal = AbortSignal.timeout(5000);
      const [fast, slow] = await Promise.all([
        ac.columnNames('fast', { signal }),
        ac.columnNames('slow', { signal }),
      ]);

      // A table WHERE cannot change a projection's result columns, so the two
      // aliases resolve the same names off the one probe.
      expect([...fast].sort()).toEqual(['Duration', 'Timestamp']);
      expect(slow).toEqual(fast);
    });
  });

  describe('a declared table', () => {
    /**
     * The view tables `logs` and `logs_copy` over one table. A `table` entry
     * declares the table read by `logs` with three of its columns: a regular
     * column, an `ALIAS` column and a column of a `Nested` structure. No entry
     * declares the name `logs_copy` reads, so that table reads the catalog.
     * The level of `qualified` has no join and qualifies a column with the
     * table's name.
     */
    async function declaredView() {
      const tableName = await createTable(
        'logs',
        [
          'Duration UInt32',
          'ServiceName String',
          'Doubled UInt32 ALIAS Duration * 2',
          'Stored UInt32 MATERIALIZED Duration + 1',
          '`Events.Name` Array(String)',
        ].join(', '),
      );
      await insertRows(tableName, [{ Duration: 5, ServiceName: 'web', 'Events.Name': ['start'] }]);
      const declared: DeclaredTable = {
        name: tableName,
        table: tableName,
        columns: new Map([
          ['Duration', 'UInt32'],
          ['Doubled', 'UInt32'],
          ['Events.Name', 'Array(String)'],
        ]),
        pending: null,
      };
      const compiled = await resolveViewNode(
        createFrameDocument({
          tables: {
            logs: { table: { from: tableName, with: { Slow: 'Duration > 1000' } } },
            logs_copy: { table: { from: `default.${tableName}` } },
            qualified: {
              table: {
                from: { query: { select: [`${tableName}.Duration`], from: tableName } },
              },
            },
          },
        }),
        noopResolver,
        clickhouseViewDialect,
        { ...NO_HOSTED_RESOURCES, tables: new Map([[tableName, declared]]) },
        null,
        TEST_NODE_HOST,
      );
      return createAdapter(compiled);
    }

    it('reads the declared columns by name and no other column of the catalog', async () => {
      const { engine, instance } = await declaredView();
      const signal = AbortSignal.timeout(5000);
      const rows = (sql: string) =>
        engine.query<Record<string, unknown>>(
          renderCompiledQuery(
            CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, sql)),
            clickhouseDialect,
          ),
          { kind: 'panel', signal },
        );
      const refusal = (sql: string) => {
        try {
          CLICKHOUSE_COMPILER.compile(instance, clickhouseDialect.parseOrThrow(q.uncached, sql));
        } catch (error) {
          return UndeclaredColumnError.is(error) ? error.columns : error;
        }
        return undefined;
      };
      expect({
        star: await rows('SELECT * FROM logs'),
        named: await rows('SELECT Doubled, Slow, Events.Name FROM logs'),
        // The catalog's `*` holds neither the `ALIAS` nor the `MATERIALIZED` column.
        undeclaredTable: await rows('SELECT * FROM logs_copy'),
        qualified: await rows('SELECT * FROM qualified'),
        undeclaredColumn: refusal('SELECT ServiceName FROM logs'),
        materializedColumn: refusal('SELECT Stored FROM logs'),
      }).toEqual({
        star: [{ Duration: 5, Doubled: 10, 'Events.Name': ['start'], Slow: 0 }],
        named: [{ Doubled: 10, Slow: 0, 'Events.Name': ['start'] }],
        undeclaredTable: [{ Duration: 5, ServiceName: 'web', 'Events.Name': ['start'] }],
        qualified: [{ Duration: 5 }],
        undeclaredColumn: ['ServiceName'],
        materializedColumn: ['Stored'],
      });
    });

    it('answers the columns from the declaration and checks the projection against the database', async () => {
      const { autocomplete } = await declaredView();
      const signal = AbortSignal.timeout(5000);
      expect({
        names: [...(await autocomplete.columnNames('logs', { signal }))],
        columns: await autocomplete.columns({ field: '', tables: ['logs'], signal }),
        check: await autocomplete.check('logs', { signal }),
      }).toEqual({
        names: ['Duration', 'Doubled', 'Events.Name', 'Slow'],
        columns: [
          { name: 'Doubled', type: 'UInt32' },
          { name: 'Duration', type: 'UInt32' },
          { name: 'Events.Name', type: 'Array(String)' },
          { name: 'Slow', type: 'UInt8' },
        ],
        check: undefined,
      });
    });
  });
});
