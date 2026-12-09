import type { DBChannel } from '@noemata/client/types.ts';
import {
  DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
  type DBConnectionConfig,
} from '@noemata/app-config/config/db/db_config.ts';
import { checkClickHouseQueryConfig } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';

/**
 * Coordination selected by the host before constructing a database channel.
 * `database` coordinates through a table in the deployment database `name`,
 * which each connection reads and writes with its own account.
 */
export type DBChannelCoordination =
  'none' | { local: { directory: string } } | { database: { name: string } };

/**
 * Constructs one channel without requiring deployment state or credentials. The caller owns close().
 * Throws when `db.clickhouse.readonly` is not 1 or 2, or `db.clickhouse.query_settings` contains `readonly` or `enable_http_compression`.
 */
export async function createDBChannel(
  config: DBConnectionConfig,
  options: {
    coordination: DBChannelCoordination;
    /** Probe server keep-alive settings; false constructs the channel without network I/O. */
    probe: boolean;
    /** Cancels construction and probing; null leaves the probe's deadline as its lifetime. */
    signal: AbortSignal | null;
  },
): Promise<DBChannel> {
  const { coordination, probe, signal } = options;
  signal?.throwIfAborted();
  const { type, value } = fromExternalVariant(config);
  switch (type) {
    case 'clickhouse': {
      checkClickHouseQueryConfig(value);
      const { ClickHouseChannel } = await import('@noemata/clickhouse/client/channel.ts');
      signal?.throwIfAborted();
      const address = {
        hosts: value.hosts,
        request_timeout: value.request_timeout ?? DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S,
        ...(value.max_server_connections === undefined
          ? {}
          : { max_server_connections: value.max_server_connections }),
        ...(value.compression === undefined ? {} : { compression: value.compression }),
        coordination:
          coordination !== 'none' && 'database' in coordination
            ? { clickhouse_keeper: { database: coordination.database.name } }
            : coordination,
      };
      return probe ? ClickHouseChannel.open(address, signal) : new ClickHouseChannel(address);
    }
  }
}
