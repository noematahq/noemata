import type { ClickHouseClusterConfig } from '@noemata/specs/model/db/clickhouse_cluster.ts';
import {
  DEFAULT_DB_DATABASE,
  type DBConnectionConfig,
} from '@noemata/app-config/config/db/db_config.ts';
import type {
  ClickHouseQuerySettingsConfig,
  ClickHouseReadOnlyLevel,
} from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { deriveClickHouseHosts } from './derive_clickhouse_hosts.ts';

/** ClickHouse database the app reads telemetry from. */
export function deriveClickHouseDatabase(db: ProjectClickHouseConfig): string {
  return fromExternalVariant(db.clickhouse).value.default_database ?? DEFAULT_DB_DATABASE;
}

/**
 * ClickHouse database the managed collector exports telemetry into. Uses
 * `collect.collector.binary.database` when set, or the app's database otherwise.
 */
export function deriveCollectorDatabase(
  config: Pick<ProjectConfig, 'collect'>,
  db: ProjectClickHouseConfig,
): string {
  const collector = config.collect?.collector;
  const database = collector && 'binary' in collector ? collector.binary.database : undefined;
  return database ?? deriveClickHouseDatabase(db);
}

/** Returns whether the project starts and manages its ClickHouse instance. */
export function isManagedClickHouse(db: ProjectClickHouseConfig): boolean {
  return !('external' in db.clickhouse);
}

/**
 * Query request timeout in seconds, when set. Left `undefined` to let the
 * runtime apply its own default ({@link DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S}),
 * keeping a single source of truth for the default.
 */
export function deriveClickHouseRequestTimeout(db: ProjectClickHouseConfig): number | undefined {
  return fromExternalVariant(db.clickhouse).value.request_timeout;
}

/** The `readonly` level of data queries, when set. */
function deriveClickHouseReadOnly(
  db: ProjectClickHouseConfig,
): ClickHouseReadOnlyLevel | undefined {
  return fromExternalVariant(db.clickhouse).value.readonly;
}

/** The cluster `clusterAllReplicas(_cluster_name, …)` reads, when set. */
export function deriveClickHouseCluster(
  db: ProjectClickHouseConfig,
): ClickHouseClusterConfig | undefined {
  return fromExternalVariant(db.clickhouse).value.cluster;
}

/** Passthrough ClickHouse query settings, when set. */
export function deriveClickHouseQuerySettings(
  db: ProjectClickHouseConfig,
): ClickHouseQuerySettingsConfig | undefined {
  return fromExternalVariant(db.clickhouse).value.query_settings;
}

/** Configured result compression setting, or `undefined` when unset. */
function deriveClickHouseCompression(db: ProjectClickHouseConfig): boolean | undefined {
  return fromExternalVariant(db.clickhouse).value.compression;
}

/**
 * Server-wide cap on concurrent queries to the database, when set. `undefined`
 * means no cap — there is no default to fall back to, so it stays absent rather
 * than being materialized into a number here.
 */
function deriveClickHouseMaxServerConnections(db: ProjectClickHouseConfig): number | undefined {
  return fromExternalVariant(db.clickhouse).value.max_server_connections;
}

/** Per-tab cap on concurrent queries to the server, when set. Absent means no cap. */
export function deriveClickHouseMaxClientConnections(
  db: ProjectClickHouseConfig,
): number | undefined {
  return fromExternalVariant(db.clickhouse).value.max_client_connections;
}

/**
 * The project's ClickHouse connection as the server-side config shape, without
 * the accounts that connect to it — what
 * gets written into `server.yml` and what the CLI itself hands to
 * `ClickHouseClientConnection` when it connects directly (`noemata publish`).
 * Shared so the connection the CLI opens can't drift from the one it told the
 * server to open. `portOffset` is the worktree port offset of the project.
 */
export function deriveClickHouseConnection(
  db: ProjectClickHouseConfig,
  portOffset: number,
): DBConnectionConfig['clickhouse'] {
  const requestTimeout = deriveClickHouseRequestTimeout(db);
  const readonly = deriveClickHouseReadOnly(db);
  const cluster = deriveClickHouseCluster(db);
  const querySettings = deriveClickHouseQuerySettings(db);
  const compression = deriveClickHouseCompression(db);
  const maxServerConnections = deriveClickHouseMaxServerConnections(db);
  const maxClientConnections = deriveClickHouseMaxClientConnections(db);
  return {
    hosts: deriveClickHouseHosts(db, portOffset),
    default_database: deriveClickHouseDatabase(db),
    ...(requestTimeout !== undefined ? { request_timeout: requestTimeout } : {}),
    ...(readonly !== undefined ? { readonly } : {}),
    ...(cluster !== undefined ? { cluster } : {}),
    ...(querySettings !== undefined ? { query_settings: querySettings } : {}),
    ...(compression !== undefined ? { compression } : {}),
    ...(maxServerConnections !== undefined ? { max_server_connections: maxServerConnections } : {}),
    ...(maxClientConnections !== undefined ? { max_client_connections: maxClientConnections } : {}),
  };
}
