import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { InMemoryRuntime } from '@noemata/frames/shared/db/in_memory_engine.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { createClickHouseDBEngine } from '../shared/db/create_clickhouse_db_runtime.ts';
import type { ResourceLedgerReader } from '../shared/db/resources/resource_ledger_store.ts';
import type { ClickHouseBrowserChannel } from './browser_channel.ts';

/** Creates a database engine that uses the browser tab's shared channel. */
export function createBrowserDBEngine(
  channel: ClickHouseBrowserChannel,
  deployment: AuthContextResponse['deployment'],
  logger: Logger,
  ledger: ResourceLedgerReader,
  inMemory?: InMemoryRuntime,
): DBEngine {
  if (!('clickhouse' in deployment)) {
    throw new Error(`Unsupported deployment type: ${JSON.stringify(Object.keys(deployment))}`);
  }
  return createClickHouseDBEngine({
    cache: null,
    dispatch: channel.dispatch,
    connection: { url: channel.url, fetch: channel.fetch },
    logger,
    deployment: deployment.clickhouse.database,
    ledger,
    inMemory: inMemory ?? null,
    requestTimeoutSeconds: channel.requestTimeoutSeconds ?? null,
    readOnlyLevel: deployment.clickhouse.readonly,
    clusterName: deployment.clickhouse.cluster,
    querySettings: deployment.clickhouse.query_settings ?? null,
  });
}
