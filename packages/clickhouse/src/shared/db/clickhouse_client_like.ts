import type { ClickHouseClient } from '@clickhouse/client';

/**
 * The public surface of `@clickhouse/client`'s Node `ClickHouseClient` that
 * Noemata depends on. Defined as a `Pick` so that real `ClickHouseClient`
 * instances always satisfy it, while test shims (e.g. the chDB-backed one in
 * `shared/testing/chdb_client.ts`) only need to implement these six methods.
 *
 * The full class has private fields and therefore cannot be satisfied
 * structurally without a real instance; narrowing to the methods we use
 * removes that constraint. Code shared with the browser client takes
 * `DispatchClient` instead.
 */
export type ClickHouseClientLike = Pick<
  ClickHouseClient,
  'query' | 'insert' | 'command' | 'exec' | 'ping' | 'close'
>;
