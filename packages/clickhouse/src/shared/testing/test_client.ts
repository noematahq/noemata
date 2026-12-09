import { ClickHouseLogLevel, createClient } from '@clickhouse/client';
import type { ClickHouseClientLike } from '../db/clickhouse_client_like.ts';
import { ClickHouseClientDispatch, type DispatchClient } from '../db/client_dispatch.ts';
import type { ClickHouseByteStream } from '../db/collect_stream_bytes.ts';
import type { ClickHouseConnection } from '../db/create_clickhouse_db_runtime.ts';
import { CLICKHOUSE_HTTP_TEST_PORT } from '../test_ports.ts';
import { acquireChDBSession } from './chdb_session_registry.ts';
import { createChDBClient } from './chdb_client.ts';
import { createChDBExternalTablesExecutor } from './chdb_external_tables_executor.ts';
import { isChDBEngine } from './test_engine.ts';

const DEFAULT_SESSION_ID = 'noemata-test-default';

export const TEST_CLICKHOUSE_URL = `http://localhost:${CLICKHOUSE_HTTP_TEST_PORT}`;

export interface TestClientOptions {
  /**
   * Logical session id. When two tests pass the same id, they share a
   * chDB `Session` (and therefore see each other's temp tables / data).
   * Defaults to a single per-worker id so existing tests — which
   * implicitly assume one shared client per file — work unchanged.
   *
   * Only meaningful in the chDB database; ignored when running against a
   * real ClickHouse server.
   */
  sessionId?: string;
  /** The database the client's statements run in, like a server connection's `database`; the session's by default. */
  database?: string;
}

/**
 * Construct a {@link ClickHouseClientLike} for integration tests. Routes
 * to the real `@clickhouse/client` (HTTP to the docker test container)
 * or to the in-process chDB shim depending on `NOEMATA_CH_ENGINE`.
 *
 * The shared connection state across {@link createTestClient} and
 * {@link createTestConnection} for the same `sessionId` is what lets
 * `client.command(CREATE TABLE ...)` and a subsequent
 * `executeWithExternalTables(...)` see the same data: both reach the
 * same chDB `Session` via the registry.
 */
export function createTestClient(options?: TestClientOptions): ClickHouseClientLike {
  if (isChDBEngine()) {
    const handle = acquireChDBSession(options?.sessionId ?? DEFAULT_SESSION_ID);
    return createChDBClient(handle, { database: options?.database ?? null });
  }
  return createClient({
    url: TEST_CLICKHOUSE_URL,
    ...(options?.database === undefined ? {} : { database: options.database }),
    log: { level: ClickHouseLogLevel.OFF },
  });
}

/**
 * A dispatch over a test client, with no budget: a test has no channel, and
 * nothing here contends for one.
 */
export function createTestDispatch<Stream extends ClickHouseByteStream>(
  client: DispatchClient<Stream>,
): ClickHouseClientDispatch<Stream> {
  return new ClickHouseClientDispatch(client, undefined);
}

/**
 * Construct a {@link ClickHouseConnection} for the external-tables path.
 * In chDB mode the connection carries an
 * `externalTablesExecutor` bound to the same session id as
 * {@link createTestClient}; in docker mode it falls back to the raw HTTP
 * transport pointing at the test ClickHouse URL.
 */
export function createTestConnection(options?: TestClientOptions): ClickHouseConnection {
  if (isChDBEngine()) {
    const handle = acquireChDBSession(options?.sessionId ?? DEFAULT_SESSION_ID);
    return {
      url: new URL(TEST_CLICKHOUSE_URL),
      fetch,
      externalTablesExecutor: createChDBExternalTablesExecutor(handle),
    };
  }
  return { url: new URL(TEST_CLICKHOUSE_URL), fetch };
}
