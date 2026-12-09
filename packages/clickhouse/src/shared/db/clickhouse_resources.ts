import type { DBResourceDriver } from '@noemata/frames/shared/db/resources/resource_driver.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { discoverClickHouseResources, engineCatalogRead } from './clickhouse_discover.ts';
import type { ResourceLedgerReader } from './resources/resource_ledger_store.ts';
import { clickhouseSQLDriver } from './clickhouse_sql_driver.ts';

/** Creates a ClickHouse resource driver backed by catalog data and the ledger. */
export function createClickHouseResourceDriver(
  logger: Logger,
  deployment: string,
  ledger: ResourceLedgerReader,
): DBResourceDriver {
  return {
    ...clickhouseSQLDriver.resources,
    discover: (tables, query) =>
      discoverClickHouseResources({
        tables,
        read: engineCatalogRead(query),
        logger,
        deployment,
        ledger,
        // Discovery results outlive individual queries.
        signal: new AbortController().signal,
      }),
  };
}
