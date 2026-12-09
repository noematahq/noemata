import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { CLICKHOUSE_PINNED_SETTINGS } from '@noemata/clickhouse-sql/pinned_settings.ts';
import { DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S } from '@noemata/app-config/config/db/db_config.ts';
import {
  assertNoReservedSetting,
  type ClickHouseReadOnlyLevel,
} from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { Table } from '@noemata/table/table.ts';
import {
  collectInputSources,
  databaseSource,
  type HeaderRecord,
} from '@noemata/table/table_source.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import type { DBDriver, DBSendOptions } from '@noemata/frames/shared/db/db_driver.ts';
import type { OwnedDBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { QueryCacheOptions } from '@noemata/frames/shared/db/query_cache.ts';
import type { InMemoryRuntime } from '@noemata/frames/shared/db/in_memory_engine.ts';
import type { QueryTimeout } from '@noemata/frames/shared/db/query_options.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { clickhouseQueryParams } from './clickhouse_query_params.ts';
import { clickHouseClusterName } from './clickhouse_cluster_name.ts';
import type { ResourceLedgerReader } from './resources/resource_ledger_store.ts';
import type { ClickHouseDispatch, ClickHouseQuerySettings } from './clickhouse_dispatch.ts';
import { withArrowStreamFormat, withArrowStreamSettings } from './result_transport.ts';
import { readOnlyQuerySettings } from './read_only_settings.ts';
import { collectStreamBytes } from './collect_stream_bytes.ts';
import { createClickHouseResourceDriver } from './clickhouse_resources.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';
import {
  dataTableToClickHouseExternal,
  type ClickHouseExternalTable,
} from './clickhouse_external_table.ts';
import type { ClickHouseRequest } from './clickhouse_request.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';
import { parseClickHouseSummary } from './clickhouse_summary.ts';

/**
 * Connection info for raw HTTP requests to ClickHouse — the external-tables
 * path, which `@clickhouse/client` can't serve (see
 * {@link executeWithExternalTables}).
 *
 * `url` is whatever endpoint speaks ClickHouse's HTTP protocol for this
 * environment, not necessarily ClickHouse itself: on the server it is the DB
 * host, in the browser the server's `CLICKHOUSE_PROXY_PATH` pass-through. The
 * browser therefore never holds DB credentials or reaches ClickHouse directly.
 */
/** Sends one HTTP request to a ClickHouse endpoint and resolves with its response. */
export type ClickHouseFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ClickHouseConnection {
  url: URL;
  database?: string;
  /**
   * Sends the `multipart/form-data` POST of a query with external tables. In
   * the browser it is the channel's transport, so these queries reach the
   * same response hooks as the channel's other queries.
   */
  fetch: ClickHouseFetch;
  /**
   * Optional override for the external-tables transport. When set, queries
   * that carry external tables are dispatched through this executor
   * instead of the default `multipart/form-data` HTTP POST. Used by
   * integration tests to run the same queries against an in-process
   * chDB engine.
   */
  externalTablesExecutor?: ExternalTablesExecutor;
}

/**
 * Pluggable transport for a single query plus its external tables.
 * The default implementation in {@link executeWithExternalTables} posts
 * the request and table data via multipart HTTP. Tests can swap in a
 * chDB-backed executor that materializes the same Arrow IPC bytes as
 * temporary tables in-process.
 */
export interface ExternalTablesExecutor {
  execute(
    request: ClickHouseRequest,
    externalTables: ClickHouseExternalTable[],
    connection: ClickHouseConnection,
  ): Promise<Table>;
}

/**
 * The default query settings a `DBEngine` ships for a given request
 * timeout and read-only level: `max_execution_time` (seconds) as a server-side
 * backstop that caps how long ClickHouse spends on a runaway dashboard query
 * even when client-side cancellation (request timeout / disconnect) fails to
 * land, and the {@link readOnlyQuerySettings} of `readOnlyLevel`.
 *
 * `db.clickhouse.query_settings` and per-query settings can override defaults
 * key by key, except for the read-only settings. `max_execution_time` uses the
 * same value as the client request timeout.
 *
 * The pinned join, empty-aggregate, cast-nullability, and distinct-count
 * settings align local planning with remote execution. Connection and statement
 * settings can override these defaults.
 *
 * `enable_materialized_cte = 1` enables once-per-statement evaluation of
 * `WITH name AS MATERIALIZED (...)` bodies. Rollup DDL doesn't need this query
 * setting, so it is not in `CLICKHOUSE_PINNED_SETTINGS`.
 *
 * Scope is data queries only: autocomplete sets its own tighter timeout, and
 * admin/DDL/file-store paths use the connection directly, not this engine.
 */
export function defaultQuerySettings(
  requestTimeoutSeconds: number,
  readOnlyLevel: ClickHouseReadOnlyLevel,
): ClickHouseQuerySettings {
  return {
    max_execution_time: requestTimeoutSeconds,
    ...readOnlyQuerySettings(readOnlyLevel),
    ...CLICKHOUSE_PINNED_SETTINGS,
    enable_materialized_cte: 1,
  };
}

export interface ClickHouseDriverOptions {
  /**
   * How statements reach the database. Governed by whatever owns it — a
   * channel, in every environment that has one — which is why the driver takes
   * a route rather than a driver client.
   */
  dispatch: ClickHouseDispatch;
  connection: ClickHouseConnection;
  logger: Logger;
  /** Deployment name used as the rollup target database and the `_deployment_name` scalar. */
  deployment: string;
  /**
   * The `_cluster_name` scalar, resolved from `db.clickhouse.cluster` by
   * `resolveClickHouseClusterName`.
   */
  clusterName: string;
  /**
   * Ledger reader used to discover rollups over each physical table.
   */
  ledger: ResourceLedgerReader;
  /**
   * Query request timeout in seconds (from `db.clickhouse.request_timeout`).
   * Seeds the default `max_execution_time` backstop; null selects
   * {@link DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S}. The client-side request
   * timeout is set separately where each ClickHouse client is created.
   */
  requestTimeoutSeconds: number | null;
  /** The `readonly` level of every query, resolved from `db.clickhouse.readonly`. */
  readOnlyLevel: ClickHouseReadOnlyLevel;
  /**
   * ClickHouse settings sent with every query this driver dispatches
   * (e.g. `max_threads`), typically the deployment's
   * `db.clickhouse.query_settings`. Layered over the request-timeout-derived
   * {@link defaultQuerySettings} and, in turn, under per-query settings
   * (`QueryOptions.settings`) — each wins key-by-key over the layer beneath
   * it. Null selects only the built-in defaults. Throws
   * `ReservedQuerySettingError` when it contains `readonly` or
   * `enable_http_compression`.
   */
  querySettings: ClickHouseQuerySettings | null;
}

/**
 * `SELECT *` omits MATERIALIZED and ALIAS columns, which are perfectly
 * queryable (`system.parts.part_name`, `otel_logs`'s `__otel_materialized_*`).
 * `QueryOptions.allColumns` turns these on; a probe and the lookup it gates
 * must both set it or they disagree.
 */
const ASTERISK_INCLUDE_HIDDEN = {
  asterisk_include_materialized_columns: 1,
  asterisk_include_alias_columns: 1,
} as const;

/** `QueryOptions.timeout` as ClickHouse settings: `break` returns the rows produced so far, `throw` fails. */
function timeoutSettings(timeout: QueryTimeout | undefined): ClickHouseQuerySettings {
  if (timeout === undefined) {
    return {};
  }
  return {
    max_execution_time: timeout.ms / 1000,
    timeout_overflow_mode: timeout.onTimeout === 'partial' ? 'break' : 'throw',
  };
}

/**
 * The {@link DBDriver} for ClickHouse: the dialect, the two statement forms,
 * the three transports (rows over the dispatch, Arrow over the dispatch's raw
 * stream, Arrow with external tables over a multipart POST), resource discovery
 * over the `system` tables, measure lowering, and how the metadata
 * lookups are spelled. Everything shared across databases, from the query span
 * to the cache, the compiler and the metadata adapter, is the engine's
 * ({@link createDBEngine}).
 */
export function createClickHouseDriver(options: ClickHouseDriverOptions): DBDriver {
  const { dispatch, connection, logger } = options;
  assertNoReservedSetting(options.querySettings, 'db.clickhouse.query_settings');
  const readOnly = readOnlyQuerySettings(options.readOnlyLevel);
  const baseSettings = {
    ...defaultQuerySettings(
      options.requestTimeoutSeconds ?? DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
      readOnly.readonly,
    ),
    ...(options.querySettings ?? {}),
  };

  const queryDialect = new ClickHouseDialect(baseSettings);

  function toExternalTables(data: Map<string, Table>): ClickHouseExternalTable[] {
    const tables: ClickHouseExternalTable[] = [];
    for (const [name, table] of data) {
      tables.push(dataTableToClickHouseExternal(name, table));
    }
    return tables;
  }

  async function send(statement: QueryFragmentObject, sendOptions: DBSendOptions): Promise<any> {
    const { work, signal } = sendOptions;
    const clickhouseSettings = sendOptions.settings as ClickHouseQuerySettings;
    const provenance = { text: sendOptions.text, executed: statement.sql };

    if (sendOptions.format === 'json') {
      return dispatch.query(
        {
          query: statement.sql,
          query_params: clickhouseQueryParams(statement.parameters, statement.sql),
          clickhouse_settings: clickhouseSettings,
          format: 'JSONEachRow',
        },
        work,
        signal,
      );
    }

    // The executors stamp `Table.source` themselves (user SQL → executed SQL,
    // transport headers, and the related input tables), so the provenance
    // survives the engine's cache.
    if (sendOptions.data !== undefined) {
      // The tables' bytes are serialized here, inside the engine's fetch, so
      // a cache hit or a joined in-flight call skips materializing them:
      // `dataTableToClickHouseExternal` compacts and re-encodes every table
      // on each call, which for a `defer`'d sub-query result is the same
      // work the pipeline just did.
      return executeWithExternalTables(
        {
          query: statement.sql,
          query_params: clickhouseQueryParams(statement.parameters, statement.sql),
          clickhouse_settings: clickhouseSettings,
          signal,
        },
        toExternalTables(sendOptions.data),
        connection,
        { ...provenance, inputs: collectInputSources(sendOptions.data) },
        { work, onBytes: sendOptions.onBytes, onRequestBytes: sendOptions.onRequestBytes },
      );
    }

    // The client's `query()` does not support ArrowStream, so the statement
    // carries `FORMAT ArrowStream` itself and goes through `exec`.
    const result = await dispatch.exec(
      {
        query: withArrowStreamFormat(statement.sql),
        query_params: clickhouseQueryParams(statement.parameters, statement.sql),
        clickhouse_settings: withArrowStreamSettings(clickhouseSettings),
      },
      work,
      signal,
    );
    const buffer = await collectStreamBytes(result.stream);
    sendOptions.onBytes?.(buffer.byteLength);
    return Table.fromArrowIPC(buffer).withSource(
      databaseSource({
        ...provenance,
        parameters: statement.parameters,
        transport: {
          requestHeaders: result.request_headers,
          // CH types header values as `string | string[] | undefined`;
          // server headers are never undefined in practice.
          responseHeaders: result.response_headers as HeaderRecord,
          queryId: result.query_id,
        },
      }),
    );
  }

  return {
    ...clickhouseSQLDriver,
    queryDialect,
    resolveQueryOptions(queryOptions) {
      assertNoReservedSetting(
        queryOptions.settings?.clickhouse ?? null,
        "The statement's `settings.clickhouse`",
      );
      const overrides = {
        ...timeoutSettings(queryOptions.timeout),
        ...(queryOptions.allColumns ? ASTERISK_INCLUDE_HIDDEN : {}),
        ...queryOptions.settings?.clickhouse,
      };
      return {
        // Configured and per-query settings can't change the read-only settings.
        settings: { ...baseSettings, ...overrides, ...readOnly },
        inMemoryDialect: queryDialect.withQuerySettings(overrides),
      };
    },
    dialect: 'clickhouse',
    namespace: connection.database,
    deployment: options.deployment,
    clusterName: (settings) => clickHouseClusterName(settings, options.clusterName),
    render(node, renderOptions) {
      return queryDialect.render(node, renderOptions);
    },
    send,
    resultSummary(transport) {
      return parseClickHouseSummary(transport.responseHeaders);
    },
    resources: createClickHouseResourceDriver(logger, options.deployment, options.ledger),
  };
}

/**
 * Create a `DBEngine` backed by ClickHouse: the shared engine over the
 * ClickHouse driver. The creator disposes it when the engine ends
 * (`OwnedDBEngine`).
 */
export function createClickHouseDBEngine(
  options: ClickHouseDriverOptions & {
    /** Null selects the default query cache. */
    cache: QueryCacheOptions | null;
    /** Null plans and runs in-memory work on a calling-thread engine that the result owns. */
    inMemory: InMemoryRuntime | null;
  },
): OwnedDBEngine {
  return createDBEngine(createClickHouseDriver(options), {
    logger: options.logger,
    cache: options.cache ?? undefined,
    inMemory: options.inMemory ?? undefined,
  });
}
