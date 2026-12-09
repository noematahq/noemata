import { tableFromArrays, tableToIPC } from '@uwdata/flechette';
import { ClickHouseError } from '@clickhouse/client-web';
import { context, trace } from '@opentelemetry/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerLoggerProvider, initServerTelemetry } from '@noemata/telemetry/server';
import { TelemetryCapture, registerTelemetryCapture } from '@noemata/telemetry';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_MEMORY_USAGE,
  ATTR_NOEMATA_DB_QUERY_ID,
  ATTR_NOEMATA_DB_READ_ROWS,
  ATTR_NOEMATA_DB_SERVER_ELAPSED,
} from '@noemata/telemetry/semconv';
import { Table } from '@noemata/table/table.ts';
import { DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S } from '@noemata/app-config/config/db/db_config.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { DBViewMetadata } from '@noemata/frames/shared/db/db_view_metadata.ts';
import type { ParameterizedViewNode } from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { ReservedQuerySettingError } from '@noemata/specs/model/db/clickhouse_query_settings_errors.ts';
import { unroutedInstance } from '@noemata/frames/shared/testing/compile_view.ts';
import { buildView } from '../testing/clickhouse_view_fixtures.ts';
import { parseClickHouseSummary } from './clickhouse_summary.ts';
import { ARROW_STREAM_DEFAULTS, ARROW_STREAM_SETTINGS } from './result_transport.ts';
import type { ClickHouseDispatch, ClickHouseStatement } from './clickhouse_dispatch.ts';
import {
  createClickHouseDBEngine,
  defaultQuerySettings,
  type ClickHouseConnection,
} from './create_clickhouse_db_runtime.ts';
import { NO_RESOURCE_LEDGER } from './resources/resource_ledger_store.ts';

const logger = new ServerLoggerProvider().get();
const connection: ClickHouseConnection = {
  url: new URL('http://127.0.0.1:8123'),
  fetch: (input, init) => fetch(input, init),
};
const DEFAULT_SETTINGS = defaultQuerySettings(DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S, 1);

/**
 * What the Arrow path sends: the ArrowStream defaults under the caller's
 * settings, plus the ArrowStream contract, which every `FORMAT ArrowStream`
 * request carries so the result is never LZ4-framed. See `result_transport.ts`.
 */
const ARROW_DEFAULTS = { ...ARROW_STREAM_DEFAULTS, ...DEFAULT_SETTINGS, ...ARROW_STREAM_SETTINGS };

/**
 * A dispatch whose every method fails the test if invoked: the external-tables
 * path posts through its own executor and must never reach the client.
 */
function throwingDispatch(): ClickHouseDispatch {
  const fail = (method: string) => (): never => {
    throw new Error(`dispatch.${method} must not be called on the external-tables path`);
  };
  return { query: fail('query'), exec: fail('exec') };
}

const ext = Table.fromArrays({
  id: [1, 2, 3],
  name: ['alice', 'bob', 'charlie'],
});

function data() {
  return new Map([['ext', ext]]);
}

/** A never-aborting signal — these tests don't exercise cancellation. */
const signal = new AbortController().signal;

/** Minimal ArrowStream IPC payload a fake `exec` can stream back. */
const ipcBytes = tableToIPC(tableFromArrays({ n: [1] }), { format: 'stream' })!;

/**
 * A dispatch whose `exec` / `query` record their statements and resolve
 * immediately. `response` overrides what the server is pretending to have
 * reported back — the cache-accounting tests vary the summary header.
 */
function capturingDispatch(response?: { queryId?: string; summary?: string }) {
  const exec = vi.fn(async (_statement: ClickHouseStatement, _work: DBWork) => ({
    stream: (async function* () {
      yield ipcBytes;
    })(),
    query_id: response?.queryId ?? 'test-query',
    response_headers: response?.summary ? { 'x-clickhouse-summary': response.summary } : {},
    request_headers: {},
  }));
  const query = vi.fn(async (_statement: ClickHouseStatement, _work: DBWork) => []);
  const dispatch = { exec, query } as unknown as ClickHouseDispatch;
  return { dispatch, exec, query };
}

/** Arrow query options over an inline-data map. */
function arrow(tables: Map<string, Table>) {
  return { kind: 'panel' as const, format: 'arrow' as const, data: tables, signal };
}

describe('createClickHouseDBEngine — query settings passthrough', () => {
  it('makes data queries read-only and cancels them after client disconnect', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      readonly: 1,
      cancel_http_readonly_queries_on_client_close: 1,
    });
  });

  it('uses configured join settings in the in-memory dialect', () => {
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: throwingDispatch(),
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: { join_default_strictness: 'ALL', join_use_nulls: 1 },
    });
    expect(engine.queryDialect.inMemoryStatements.settings).toMatchObject({
      join_all: true,
      rules: { unmatched_join_null: true },
    });
    expect(
      engine.queryDialect.inMemoryTypeRules.joinNullExtension(
        { value: { integer: { bits: 32, signed: true } }, nullable: false },
        engine.queryDialect.inMemoryRuleSettings,
      ),
    ).toEqual({
      type: { value: { integer: { bits: 32, signed: true } }, nullable: true },
      value: null,
    });
  });

  it('plans nothing in memory when the configured settings set legacy greatest NULLs, a limit or an offset', () => {
    const engine = (querySettings: Record<string, number> | null) =>
      createClickHouseDBEngine({
        inMemory: null,
        cache: null,
        requestTimeoutSeconds: null,
        readOnlyLevel: 1,
        clusterName: 'default',
        dispatch: throwingDispatch(),
        connection,
        logger,
        deployment: 'noemata',
        ledger: NO_RESOURCE_LEDGER,
        querySettings,
      });
    expect({
      legacy: engine({ least_greatest_legacy_null_behavior: 1 }).resolveQueryOptions({})
        .inMemoryDialect,
      limit: engine({ limit: 1 }).resolveQueryOptions({}).inMemoryDialect,
      offset: engine({ offset: 1 }).resolveQueryOptions({}).inMemoryDialect,
      default: engine(null).resolveQueryOptions({}).inMemoryDialect === undefined,
    }).toEqual({ legacy: undefined, limit: undefined, offset: undefined, default: false });
  });

  it('sends the default settings when none are configured', async () => {
    const { dispatch, exec } = capturingDispatch();
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });

    await remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal });

    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0]![0].clickhouse_settings).toEqual(ARROW_DEFAULTS);
  });

  it('propagates a map-prefix failure without changing query settings or retrying', async ({
    onTestFinished,
  }) => {
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const { dispatch, exec } = capturingDispatch();
    exec.mockRejectedValueOnce(
      new ClickHouseError({
        code: '33',
        type: 'CANNOT_READ_ALL_DATA',
        message:
          'Cannot read all data. Bytes read: 0. Bytes expected: 8: (while reading prefix of column ResourceAttributes.key_k8s.node.name).',
      }),
    );
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });
    await expect(
      remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal: lifetime.signal }),
    ).rejects.toThrow('Cannot read all data');
    expect(exec.mock.calls.map(([request]) => request.clickhouse_settings)).toEqual([
      ARROW_DEFAULTS,
    ]);
  });

  it('sends the configured settings on the arrow path', async () => {
    const { dispatch, exec } = capturingDispatch();
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: { max_threads: 2 },
    });

    await remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal });

    expect(exec.mock.calls[0]![0].clickhouse_settings).toEqual({
      ...ARROW_DEFAULTS,
      max_threads: 2,
    });
  });

  it('layers per-query settings over the configured ones', async () => {
    const { dispatch, exec } = capturingDispatch();
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: { max_threads: 2 },
    });

    await remote.query('SELECT 1', {
      kind: 'panel',
      format: 'arrow',
      signal,
      timeout: { ms: 100, onTimeout: 'reject' },
      settings: { clickhouse: { max_execution_time: 0.5, max_threads: 4 } },
    });

    expect(exec.mock.calls[0]![0].clickhouse_settings).toEqual({
      ...ARROW_STREAM_DEFAULTS,
      ...DEFAULT_SETTINGS,
      max_execution_time: 0.5,
      timeout_overflow_mode: 'throw',
      max_threads: 4,
      ...ARROW_STREAM_SETTINGS,
    });
  });

  function engineWith(options: {
    readOnlyLevel: 1 | 2;
    querySettings: Record<string, string | number | boolean> | null;
  }) {
    const { dispatch, query } = capturingDispatch();
    const engine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      clusterName: 'default',
      ledger: NO_RESOURCE_LEDGER,
      ...options,
    });
    return { engine, query };
  }

  it('sends the configured read-only level over configured and per-query settings', async () => {
    const { engine, query } = engineWith({
      readOnlyLevel: 2,
      querySettings: { cancel_http_readonly_queries_on_client_close: 0 },
    });

    await engine.query('SELECT 1', {
      kind: 'panel',
      signal,
      settings: { clickhouse: { cancel_http_readonly_queries_on_client_close: 0 } },
    });

    expect(query.mock.calls[0]![0].clickhouse_settings).toMatchObject({
      readonly: 2,
      cancel_http_readonly_queries_on_client_close: 1,
    });
  });

  it('rejects `readonly` in the configured query settings', () => {
    expect(() => engineWith({ readOnlyLevel: 1, querySettings: { readonly: 0 } })).toThrow(
      ReservedQuerySettingError,
    );
  });

  it.each([{ readonly: 2 }, { enable_http_compression: 0 }])(
    'rejects %j in per-query settings',
    async (settings) => {
      const { engine, query } = engineWith({ readOnlyLevel: 1, querySettings: null });

      await expect(
        engine.query('SELECT 1', { kind: 'panel', signal, settings: { clickhouse: settings } }),
      ).rejects.toThrow(ReservedQuerySettingError);
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('sends the configured settings on the json path', async () => {
    const { dispatch, query } = capturingDispatch();
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: { max_threads: 2 },
    });

    await remote.query('SELECT 1', { kind: 'panel', signal });

    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toMatchObject({ clickhouse_settings: { max_threads: 2 } });
  });

  it('hands the configured settings to the external-tables transport', async () => {
    const executor = {
      execute: vi.fn(async (_request: { clickhouse_settings?: Record<string, unknown> }) =>
        Table.fromArrays({ name: ['alice'] }),
      ),
    };
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: throwingDispatch(),
      connection: { ...connection, externalTablesExecutor: executor },
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      querySettings: { max_threads: 2 },
    });

    await remote.query('SELECT name FROM ext WHERE id > 1', {
      ...arrow(data()),
      timeout: { ms: 100, onTimeout: 'partial' },
      allColumns: true,
    });

    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(executor.execute.mock.calls[0]![0].clickhouse_settings).toEqual({
      ...DEFAULT_SETTINGS,
      max_threads: 2,
      max_execution_time: 0.1,
      timeout_overflow_mode: 'break',
      asterisk_include_alias_columns: 1,
      asterisk_include_materialized_columns: 1,
    });
  });
});

describe('parseClickHouseSummary', () => {
  it('parses the counters and converts elapsed_ns to seconds', () => {
    const summary = parseClickHouseSummary({
      'X-ClickHouse-Summary': JSON.stringify({
        read_rows: '1000000',
        read_bytes: '8000000',
        written_rows: '3',
        written_bytes: '4096',
        total_rows_to_read: '2000000',
        result_rows: '42',
        result_bytes: '1337',
        elapsed_ns: '125000000',
        memory_usage: '2925516',
      }),
    });
    expect(summary).toEqual({
      readRows: 1_000_000,
      readBytes: 8_000_000,
      writtenRows: 3,
      writtenBytes: 4096,
      totalRowsToRead: 2_000_000,
      resultRows: 42,
      resultBytes: 1337,
      serverElapsedS: 0.125,
      memoryUsage: 2_925_516,
    });
  });

  it('looks the header up case-insensitively and reads the first array value', () => {
    const summary = parseClickHouseSummary({
      'x-clickhouse-summary': [JSON.stringify({ read_rows: '5' }), 'ignored'],
    });
    expect(summary).toEqual({ readRows: 5 });
  });

  it('returns undefined for missing, empty, malformed, or all-blank summaries', () => {
    expect(parseClickHouseSummary(undefined)).toBeUndefined();
    expect(parseClickHouseSummary({})).toBeUndefined();
    expect(parseClickHouseSummary({ 'X-ClickHouse-Summary': '' })).toBeUndefined();
    expect(parseClickHouseSummary({ 'X-ClickHouse-Summary': 'not json' })).toBeUndefined();
    expect(
      parseClickHouseSummary({ 'X-ClickHouse-Summary': JSON.stringify({ read_rows: '' }) }),
    ).toBeUndefined();
  });
});

describe('createClickHouseDBEngine — remote provenance', () => {
  it('stamps the executed SQL and related input tables on the external-tables path', async () => {
    const result = Table.fromArrays({ name: ['alice'] });
    const executor = {
      execute: vi.fn(async () => result),
    };
    const remoteEngine = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: throwingDispatch(),
      connection: { ...connection, externalTablesExecutor: executor },
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });

    // A WHERE clause makes the in-memory planner refuse, so the query
    // routes through the external-tables transport (here, the stub
    // executor) — exercising the `query()` provenance stamping.
    const seeded = new Map([
      ['ext', ext.withSource({ database: { query: { executed: 'origin of ext' } } })],
    ]);
    const out = await remoteEngine.query('SELECT name FROM ext WHERE id > 1', arrow(seeded));

    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(out.source).toBeDefined();
    if (!out.source || !('database' in out.source)) {
      throw new Error('expected a database source');
    }
    expect(out.source.database.query).toEqual({
      text: 'SELECT name FROM ext WHERE id > 1',
      executed: 'SELECT name FROM ext WHERE id > 1',
    });
    expect(out.source.database.inputs?.get('ext')).toEqual({
      database: { query: { executed: 'origin of ext' } },
    });
  });
});

describe('createClickHouseDBEngine — cache accounting', () => {
  /**
   * The server's own counters, replayed verbatim to every subscriber that
   * shares the execution — which is exactly why only the one that ran it may
   * be credited with them.
   */
  const SUMMARY = JSON.stringify({
    read_rows: '1800000',
    read_bytes: '412000000',
    total_rows_to_read: '1800000',
    result_rows: '1',
    elapsed_ns: '210000000',
    memory_usage: '64000000',
  });

  /** The DB-client spans the capture holds, oldest first. */
  function dbSpans(capture: TelemetryCapture) {
    return capture
      .getSpans()
      .filter((span) => span.attributes[ATTR_DB_SYSTEM_NAME] !== undefined)
      .map((span) => ({
        cache: span.attributes[ATTR_NOEMATA_DB_CACHE],
        queryId: span.attributes[ATTR_NOEMATA_DB_QUERY_ID],
        readRows: span.attributes[ATTR_NOEMATA_DB_READ_ROWS],
        serverElapsed: span.attributes[ATTR_NOEMATA_DB_SERVER_ELAPSED],
        memoryUsage: span.attributes[ATTR_NOEMATA_DB_MEMORY_USAGE],
      }));
  }

  let capture: TelemetryCapture;
  let detach: () => void;

  beforeAll(async () => {
    // OTel globals are first-write-wins; clear whatever else the worker
    // registered so this provider records (no collector → no export).
    trace.disable();
    context.disable();
    await initServerTelemetry({});
    capture = new TelemetryCapture();
    detach = registerTelemetryCapture(capture);
  });

  afterAll(() => {
    detach?.();
    trace.disable();
    context.disable();
  });

  beforeEach(() => capture.clear());

  it('charges the server counters to the one execution, not to every read of it', async () => {
    const { dispatch, exec } = capturingDispatch({ queryId: 'server-query-1', summary: SUMMARY });
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });

    // Two blocks issuing the same query — the shape `@expr/map` produces, and
    // the reason a run report used to bill one execution several times over.
    const [a, b] = await Promise.all([
      remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal }),
      remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal }),
    ]);
    // A later read replays the latched buffer rather than joining a flight.
    await remote.query('SELECT 1', { kind: 'panel', format: 'arrow', signal });

    expect(exec).toHaveBeenCalledTimes(1);
    // Every read got the same table — the point of the cache.
    expect([a.numRows, b.numRows]).toEqual([1, 1]);
    expect(dbSpans(capture)).toEqual([
      {
        cache: 'miss',
        queryId: 'server-query-1',
        readRows: 1_800_000,
        serverElapsed: 0.21,
        memoryUsage: 64_000_000,
      },
      // Both carry the query id — which execution served them — and none of
      // its cost.
      {
        cache: 'shared',
        queryId: 'server-query-1',
        readRows: undefined,
        serverElapsed: undefined,
        memoryUsage: undefined,
      },
      {
        cache: 'hit',
        queryId: 'server-query-1',
        readRows: undefined,
        serverElapsed: undefined,
        memoryUsage: undefined,
      },
    ]);
  });

  it('shares one execution across concurrent and repeat external-tables queries', async () => {
    const executor = { execute: vi.fn(async () => Table.fromArrays({ name: ['alice'] })) };
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: throwingDispatch(),
      connection: { ...connection, externalTablesExecutor: executor },
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });

    const sql = 'SELECT name FROM ext WHERE id > 1';
    await Promise.all([remote.query(sql, arrow(data())), remote.query(sql, arrow(data()))]);
    await remote.query(sql, arrow(data()));

    // `data()` binds the same `ext` instance every time, so all three describe
    // the same upload and one execution answers them.
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(dbSpans(capture).map((span) => span.cache)).toEqual(['miss', 'shared', 'hit']);
  });

  it('keys an external-tables query on the tables, not just the SQL', async () => {
    const executor = { execute: vi.fn(async () => Table.fromArrays({ name: ['alice'] })) };
    const remote = createClickHouseDBEngine({
      inMemory: null,
      cache: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch: throwingDispatch(),
      connection: { ...connection, externalTablesExecutor: executor },
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
    });

    const sql = 'SELECT name FROM ext WHERE id > 1';
    await remote.query(sql, arrow(data()));
    // Identical SQL over a different upload is a different query — sharing the
    // first result here would answer it with rows it never contained.
    await remote.query(
      sql,
      arrow(new Map([['ext', Table.fromArrays({ id: [9], name: ['zoe'] })]])),
    );

    expect(executor.execute).toHaveBeenCalledTimes(2);
    expect(dbSpans(capture).map((span) => span.cache)).toEqual(['miss', 'miss']);
  });
});

describe('createClickHouseDBEngine — the shared table-column probe', () => {
  /** Two views over the same physical table, as two frames on one engine would be. */
  const viewOver = (alias: string) =>
    buildView({ tables: { [alias]: tableBinding({ table: 'otel_logs' }) } });

  /**
   * The engine's own query cache would dedupe two identical DESCRIBEs by
   * itself, so it is given a TTL these tests deliberately outlive: what they
   * are about is the probe surviving it — a 30s TTL and a 100-entry LRU do not
   * bridge a user reading one dashboard before opening the next.
   */
  const QUERY_CACHE_TTL_MS = 20;
  const shortLivedCacheEngine = (dispatch: ClickHouseDispatch) =>
    createClickHouseDBEngine({
      inMemory: null,
      querySettings: null,
      requestTimeoutSeconds: null,
      readOnlyLevel: 1,
      clusterName: 'default',
      dispatch,
      connection,
      logger,
      deployment: 'noemata',
      ledger: NO_RESOURCE_LEDGER,
      cache: { max: 1, ttl: QUERY_CACHE_TTL_MS },
    });

  /** DESCRIBE statements dispatched through `query`. Resource discovery uses a separate path. */
  const describes = (query: ReturnType<typeof capturingDispatch>['query']) =>
    query.mock.calls
      .map(([statement]) => statement.query)
      .filter((sql) => sql.startsWith('DESCRIBE'));

  /** Outlive the query cache, so only the probe can answer the second call. */
  const afterQueryCacheExpires = () =>
    new Promise((resolve) => setTimeout(resolve, QUERY_CACHE_TTL_MS * 3));

  it('hands every adapter it creates the same probe, so one DESCRIBE serves them all', async () => {
    const { dispatch, query } = capturingDispatch();
    const shared = shortLivedCacheEngine(dispatch);

    const first = await metadataOf(shared, viewOver('logs'));
    const second = await metadataOf(shared, viewOver('events'));
    await first.columnNames('logs', { signal });
    await afterQueryCacheExpires();
    await second.columnNames('events', { signal });

    expect(describes(query)).toHaveLength(1);
    expect(describes(query)[0]).toContain('DESCRIBE (SELECT * FROM');
  });

  it("discovers a physical table's resources once, however many views it binds over it", async () => {
    const { dispatch, query } = capturingDispatch();
    const shared = shortLivedCacheEngine(dispatch);

    await shared.discover(unroutedInstance(viewOver('logs')));
    await afterQueryCacheExpires();
    await shared.discover(unroutedInstance(viewOver('events')));

    const discoveries = query.mock.calls
      .map(([statement]) => statement.query)
      .filter((sql) => sql.includes('system.data_skipping_indices'));
    expect(discoveries).toHaveLength(1);
  });

  it('does not share across engines — a probe belongs to the connection it read', async () => {
    const a = capturingDispatch();
    const b = capturingDispatch();
    const engineA = shortLivedCacheEngine(a.dispatch);
    const engineB = shortLivedCacheEngine(b.dispatch);

    await (await metadataOf(engineA, viewOver('logs'))).columnNames('logs', { signal });
    await (await metadataOf(engineB, viewOver('logs'))).columnNames('logs', { signal });

    expect(describes(a.query)).toHaveLength(1);
    expect(describes(b.query)).toHaveLength(1);
  });
});

it('resolves typed options beneath passthrough overrides before dispatch and cache lookup', async () => {
  const { dispatch, query } = capturingDispatch();
  const engine = createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    requestTimeoutSeconds: null,
    readOnlyLevel: 1,
    clusterName: 'default',
    dispatch,
    connection,
    logger,
    deployment: 'noemata',
    ledger: NO_RESOURCE_LEDGER,
    querySettings: { max_execution_time: 9, max_threads: 2 },
  });
  const options = {
    timeout: { ms: 100, onTimeout: 'partial' as const },
    allColumns: true,
    settings: { clickhouse: { max_execution_time: 0.2, asterisk_include_alias_columns: 0 } },
  };
  const resolved = engine.resolveQueryOptions(options);
  const expected = {
    ...DEFAULT_SETTINGS,
    max_execution_time: 0.2,
    max_threads: 2,
    timeout_overflow_mode: 'break',
    asterisk_include_alias_columns: 0,
    asterisk_include_materialized_columns: 1,
  };
  expect({ settings: resolved.settings, local: resolved.inMemoryDialect !== undefined }).toEqual({
    settings: expected,
    local: false,
  });
  await engine.query('SELECT 1', { ...options, kind: 'panel', signal });
  // Per-query settings may not contain `readonly`; the engine adds it.
  const expectedOverrides = Object.fromEntries(
    Object.entries(expected).filter(([key]) => key !== 'readonly'),
  );
  await engine.query('SELECT 1', {
    settings: { clickhouse: expectedOverrides },
    kind: 'panel',
    signal,
  });
  expect(query.mock.calls.map(([statement]) => statement.clickhouse_settings)).toEqual([expected]);
  await engine.query('SELECT 1', {
    ...options,
    timeout: { ms: 100, onTimeout: 'reject' },
    kind: 'panel',
    signal,
  });
  expect(query.mock.calls.map(([statement]) => statement.clickhouse_settings)).toEqual([
    expected,
    { ...expected, timeout_overflow_mode: 'throw' },
  ]);
});

/** The lookups of `view` once `engine` has read the resources of its tables. */
async function metadataOf(engine: DBEngine, view: ParameterizedViewNode): Promise<DBViewMetadata> {
  return engine.metadata(await engine.discover(unroutedInstance(view)));
}
