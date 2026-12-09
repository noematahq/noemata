import {
  clickHouseClusterConfigSchema,
  type ClickHouseClusterConfig,
} from '@noemata/specs/model/db/clickhouse_cluster.ts';
import {
  clickHouseQuerySettingsConfigSchema,
  clickHouseReadOnlyLevelSchema,
  type ClickHouseQuerySettingsConfig,
  type ClickHouseReadOnlyLevel,
} from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import { ts } from '@noemata/tinyschema';
import { type LocalServicePort, localServicePortSchema } from '../local_service_port.ts';

/** Standard ClickHouse ports, used as the base a worktree offset is added to. */
export const DEFAULT_CLICKHOUSE_HTTP_PORT = 8123;
export const DEFAULT_CLICKHOUSE_NATIVE_PORT = 9000;
/** Prometheus metrics endpoint, served on loopback by managed instances. */
export const DEFAULT_CLICKHOUSE_PROMETHEUS_PORT = 9363;
/** ClickHouse's standard native port over TLS, as ClickHouse Cloud serves it. */
export const DEFAULT_CLICKHOUSE_SECURE_NATIVE_PORT = 9440;
/** Embedded Keeper's client port (ClickHouse's standard 9181). */
export const DEFAULT_CLICKHOUSE_KEEPER_PORT = 9181;
/**
 * Embedded Keeper's Raft port. ClickHouse's conventional 9234 sits inside the
 * worktree-offset band of the Keeper client port (9181 + offsets up to 64
 * reaches 9245), so one worktree's client port could land on another's Raft
 * port; 9250 starts past that band.
 */
export const DEFAULT_CLICKHOUSE_KEEPER_RAFT_PORT = 9250;

export interface ClickHouseShared {
  /**
   * ClickHouse database the app reads telemetry from. Defaults to `default`.
   * The managed collector exports into this database unless
   * `collect.collector.binary.database` is set.
   */
  default_database?: string;
  /**
   * Query request timeout in seconds (default 60). One knob that bounds both
   * the browser client's HTTP request and the default server-side
   * `max_execution_time` backstop. Override the cap alone via `query_settings`.
   */
  request_timeout?: number;
  /**
   * The `readonly` level of data queries: `1` (the default) or `2`. Level `1`
   * rejects writes, DDL, temporary tables, table functions, and SQL settings
   * changes. Level `2` allows temporary tables, table functions, and `SETTINGS`
   * clauses inside SQL, and requires `cluster: false`.
   */
  readonly?: ClickHouseReadOnlyLevel;
  /**
   * The cluster that `clusterAllReplicas(_cluster_name, …)` reads every
   * replica of. Defaults to `default`. Set `false` for a server without a
   * cluster; a query that reads `_cluster_name` then fails.
   */
  cluster?: ClickHouseClusterConfig;
  /**
   * ClickHouse settings sent with every data query (forwarded as
   * `clickhouse_settings`), e.g. `{ "max_threads": 2 }`. A guardrail/passthrough
   * for expert tuning; the big performance knobs otherwise stay at the server's
   * own defaults. Must not contain `readonly` or `enable_http_compression`.
   */
  query_settings?: ClickHouseQuerySettingsConfig;
  /**
   * Whether ClickHouse gzip-compresses query results sent to Noemata (default
   * `true`). Applies to queries from the server, CLI, and workflows, and to
   * queries the server relays for the browser. Set `false` when ClickHouse runs
   * next to Noemata. Uncompressed results are several times larger.
   */
  compression?: boolean;
  /**
   * Queries the server keeps in flight to ClickHouse at once, across every client
   * it serves, before the rest queue. Unset (the default) means no cap.
   */
  max_server_connections?: number;
  /**
   * Queries a single browser tab keeps in flight to the server at once, before
   * the rest queue in the tab. Unset (the default) means no cap.
   */
  max_client_connections?: number;
}

interface ClickHouseLocalShared {
  http_port?: LocalServicePort;
  native_port?: LocalServicePort;
  /** Prometheus metrics port. Defaults to 9363 plus the worktree offset. */
  prometheus_port?: LocalServicePort;
  /** Embedded Keeper's client port, which ClickHouse's own ZooKeeper client connects to. Only an `fs.remote` project binds it. */
  keeper_port?: LocalServicePort;
  /** Embedded Keeper's Raft port, which a single-node Keeper binds too. Only an `fs.remote` project binds it. */
  keeper_raft_port?: LocalServicePort;
  max_memory_gb?: number;
  data_dir?: string;
}

export const clickHouseSharedSchema = ts.exact<ClickHouseShared>()(
  ts.def(
    'ClickHouseShared',
    ts.object({
      default_database: ts.string(),
      request_timeout: ts.number(),
      readonly: clickHouseReadOnlyLevelSchema,
      cluster: clickHouseClusterConfigSchema,
      query_settings: clickHouseQuerySettingsConfigSchema,
      compression: ts.boolean(),
      max_server_connections: ts.number({ minimum: 1 }),
      max_client_connections: ts.number({ minimum: 1 }),
    }),
  ),
);

const clickHouseLocalSharedSchema = ts.exact<ClickHouseLocalShared>()(
  ts.def(
    'ClickHouseLocalShared',
    ts.object({
      http_port: localServicePortSchema,
      native_port: localServicePortSchema,
      prometheus_port: localServicePortSchema,
      keeper_port: localServicePortSchema,
      keeper_raft_port: localServicePortSchema,
      max_memory_gb: ts.number(),
      data_dir: ts.string(),
    }),
  ),
);

interface ProjectClickHouseDocker {
  docker: {
    image?: string;
    tag?: string;
    name?: string;
  } & ClickHouseShared &
    ClickHouseLocalShared;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const projectClickHouseDockerSchema = ts.exact<ProjectClickHouseDocker>()(
  ts.def(
    'ProjectClickHouseDocker',
    ts.robject(
      {
        docker: ts.allOf([
          clickHouseSharedSchema,
          clickHouseLocalSharedSchema,
          ts.object({
            image: ts.string(),
            tag: ts.string(),
            name: ts.string(),
          }),
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);

interface ProjectClickHouseBinary {
  binary: {
    version?: string;
  } & ClickHouseShared &
    ClickHouseLocalShared;
}

const projectClickHouseBinarySchema = ts.exact<ProjectClickHouseBinary>()(
  ts.def(
    'ProjectClickHouseBinary',
    ts.robject(
      {
        binary: ts.allOf([
          clickHouseSharedSchema,
          clickHouseLocalSharedSchema,
          ts.object({ version: ts.string() }),
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);

interface ProjectClickHouseExternal {
  external: {
    hosts?: string;
    http_port?: number;
    native_port?: number;
  } & ClickHouseShared;
}

const projectClickHouseExternalSchema = ts.exact<ProjectClickHouseExternal>()(
  ts.def(
    'ProjectClickHouseExternal',
    ts.robject(
      {
        external: ts.allOf([
          clickHouseSharedSchema,
          ts.object({
            hosts: ts.string(),
            http_port: ts.number(),
            native_port: ts.number(),
          }),
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);

export interface ProjectClickHouseConfig {
  clickhouse: ProjectClickHouseExternal /*| ProjectClickHouseDocker*/ | ProjectClickHouseBinary;
}

export const projectClickHouseConfigSchema = ts.exact<ProjectClickHouseConfig>()(
  ts.def(
    'ProjectClickHouseConfig',
    ts.robject(
      {
        clickhouse: ts.taggedUnion([
          projectClickHouseExternalSchema,
          // projectClickHouseDockerSchema,
          projectClickHouseBinarySchema,
        ]),
      },
      { additionalProperties: false },
    ),
  ),
);
