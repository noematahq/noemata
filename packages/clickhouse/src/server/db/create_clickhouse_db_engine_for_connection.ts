import { resolveClickHouseClusterName } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import {
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
  type DBConnectionConfig,
} from '@noemata/app-config/config/db/db_config.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import {
  assertNoReservedSetting,
  checkClickHouseQueryConfig,
} from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { createClickHouseDBEngine } from '../../shared/db/create_clickhouse_db_runtime.ts';
import type { ClickHouseQuerySettings } from '../../shared/db/clickhouse_dispatch.ts';
import type { ResourceLedgerReader } from '../../shared/db/resources/resource_ledger_store.ts';
import { ClickHouseChannel } from '../client/channel.ts';
import { ClickHouseConnection } from '../client/connection.ts';

/**
 * Creates a ClickHouse-backed engine and returns functions to ping its
 * connection and to close it, which also disposes the engine.
 */
export async function createClickHouseDBEngineForConnection(options: {
  /** ClickHouse address, telemetry database, and shared settings. */
  clickhouse: DBConnectionConfig['clickhouse'];
  /** Deployment database for rollup targets. */
  deployment: string;
  /** The ClickHouse account to connect as. */
  auth: AnyAuth;
  logger: Logger;
  /** Overrides layered over the deployment’s query settings for every dispatched query. */
  querySettings?: ClickHouseQuerySettings;
  /** Maximum concurrent queries from this command. Unset disables the limit. */
  maxClientConnections?: number;
  /** Returns the ledger reader for the engine's connection. */
  ledger(connection: ClickHouseConnection): ResourceLedgerReader;
}): Promise<{
  engine: DBEngine;
  ping: () => Promise<{ success: true } | { success: false; error: string }>;
  close: () => Promise<void>;
}> {
  const { clickhouse, auth, logger, querySettings, maxClientConnections } = options;
  const readOnlyLevel = checkClickHouseQueryConfig(clickhouse);
  assertNoReservedSetting(querySettings ?? null, "The command's query settings");

  // This command's private channel limits connections for this client only.
  const channel = await ClickHouseChannel.open(
    {
      hosts: clickhouse.hosts,
      request_timeout: clickhouse.request_timeout ?? DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
      ...(maxClientConnections !== undefined
        ? { max_server_connections: maxClientConnections }
        : {}),
      ...(clickhouse.compression !== undefined ? { compression: clickhouse.compression } : {}),
      coordination: 'none',
    },
    null,
  );
  const database = defaultDatabaseOf({ clickhouse });
  const connection = channel.as({ auth, database });
  if (!(connection instanceof ClickHouseConnection)) {
    await channel.close();
    throw new Error('Expected a ClickHouse connection.');
  }
  const engine = createClickHouseDBEngine({
    inMemory: null,
    cache: null,
    dispatch: connection.dispatch,
    connection: {
      url: new URL(clickhouse.hosts),
      database,
      fetch: connection.fetch,
    },
    logger,
    deployment: options.deployment,
    ledger: options.ledger(connection),
    requestTimeoutSeconds: clickhouse.request_timeout ?? null,
    readOnlyLevel,
    clusterName: resolveClickHouseClusterName(clickhouse.cluster),
    querySettings: { ...clickhouse.query_settings, ...querySettings },
  });
  return {
    engine,
    ping: () => channel.ping(),
    close: () => {
      engine[Symbol.dispose]();
      return channel.close();
    },
  };
}
