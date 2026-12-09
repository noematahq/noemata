import {
  clickHouseClusterConfigSchema,
  type ClickHouseClusterConfig,
} from '@noemata/specs/model/db/clickhouse_cluster.ts';
import { ts } from '@noemata/tinyschema';
import {
  clickHouseQuerySettingsConfigSchema,
  clickHouseReadOnlyLevelSchema,
  type ClickHouseQuerySettingsConfig,
  type ClickHouseReadOnlyLevel,
} from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import {
  instanceIdentityConfigSchema,
  type InstanceIdentityConfig,
} from './instance_identity_config.ts';

/**
 * ClickHouse connection config.
 *
 * `hosts` is the HTTP endpoint (e.g. `http://localhost:8123`).
 * `default_database` is optional and defaults to `default` when omitted.
 */

/** Prefix for Noemata-owned tables in a deployment database. */
export const NOEMATA_TABLE_PREFIX = 'noemata';

/** Database the connection binds to (and OTel data lands in) when unset. */
export const DEFAULT_DB_DATABASE = 'default';

/**
 * Default query request timeout, in **seconds**, when `clickhouse.request_timeout`
 * is unset. Bounds both the browser client's HTTP request and the server-side
 * `max_execution_time` backstop (see {@link DBConfigClickHouse}).
 */
export const DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S = 60;

/** Default for whether ClickHouse compresses query results sent to Noemata. */
export const DEFAULT_CLICKHOUSE_COMPRESSION = true;

/**
 * The address and query settings of a ClickHouse database, without the
 * accounts that connect to it. The CLI derives this part from a project's
 * `noemata.json` and connects to it with the operator's credentials.
 */
export interface DBConnectionConfig {
  clickhouse: {
    hosts: string;
    default_database?: string;
    /**
     * Query request timeout in **seconds** (default
     * {@link DEFAULT_CLICKHOUSE_REQUEST_TIMEOUT_S}). One central knob that
     * bounds both layers of a dashboard query: the browser client's HTTP
     * request (after which it aborts and the query is cancelled server-side)
     * and the default server-side `max_execution_time` backstop. Override the
     * server cap alone by setting `query_settings.max_execution_time`.
     */
    request_timeout?: number;
    /**
     * The `readonly` level of each data query, including dashboard, browser,
     * workflow, and CLI `validate --online` and `run`. `1` (the default) or `2`;
     * level `2` also allows
     * temporary tables, table functions such as `url()`, and a `SETTINGS`
     * clause inside the SQL, and requires `cluster: false`. Writes by the file store, sessions, coordination
     * and resource-installation statements don't use this level.
     */
    readonly?: ClickHouseReadOnlyLevel;
    /**
     * The cluster that `clusterAllReplicas(_cluster_name, …)` reads every
     * replica of, bound as the `_cluster_name` scalar of every view. Defaults
     * to `default`; `false` binds a name no cluster has.
     */
    cluster?: ClickHouseClusterConfig;
    /**
     * ClickHouse settings sent with every data query. Must not contain
     * `readonly` or `enable_http_compression`.
     */
    query_settings?: ClickHouseQuerySettingsConfig;
    /**
     * Whether ClickHouse gzip-compresses query results sent to Noemata
     * (default {@link DEFAULT_CLICKHOUSE_COMPRESSION}). Applies to queries from
     * the server, CLI, and workflows, and to queries the server relays for the
     * browser. The server compresses responses to the browser separately
     * (`api.server.compression`).
     *
     * Set `false` when ClickHouse runs next to Noemata. The server decompresses
     * relayed results and compresses them again for the browser, so compression
     * on the ClickHouse hop adds CPU work on both sides without saving useful
     * bandwidth. Uncompressed results are several times larger, so keep `true`
     * when ClickHouse is in another network or region.
     */
    compression?: boolean;
    /**
     * Queries this server keeps in flight to the database at once, across every
     * client it serves; the rest queue. **Unset means no cap.**
     *
     * Bounds the whole channel to that address — relayed browser queries, the
     * file store, sessions — because the address is the resource being
     * protected and it does not care which of them is asking. Worth setting when
     * queries contend: measured on a busy deployment, the same query took 4.9x
     * longer at the median when 21 or more were in flight than when fewer than 6
     * were.
     *
     * Not a socket ceiling. Keystroke-latency work (autocomplete, schema probes)
     * is exempt and dispatches outside it, and the shared socket pool is sized
     * above it to leave that work room, so the live connection count can exceed
     * this number.
     */
    max_server_connections?: number;
    /**
     * Queries **one browser tab** keeps in flight to this server at once; the
     * rest queue in the tab. **Unset means no cap.**
     *
     * The counterpart to {@link max_server_connections}, and not a substitute
     * for it: this one bounds a single tab's share and makes the wait visible
     * where the app can show it, rather than letting one dashboard fill the
     * server's queue ahead of every other client. Over HTTP/2 the browser
     * imposes no per-origin limit of its own, so a wide dashboard really does
     * fan out as far as its panels allow.
     */
    max_client_connections?: number;
  };
}

export interface DBConfigClickHouse {
  clickhouse: DBConnectionConfig['clickhouse'] & {
    /**
     * The server's own database account. Scheduled workflow runs,
     * coordination, sessions stored in the database, and the server's reads
     * outside a request run as this account. So do the statements of a
     * request without a login, and of a request whose authentication method
     * has `run_as: instance`.
     */
    instance_identity: InstanceIdentityConfig;
  };
}

const dbConfigClickhouseSchema = ts.exact<DBConfigClickHouse>()(
  ts.def(
    'DBConfigClickHouse',
    ts.robject({
      clickhouse: ts.object(
        {
          hosts: ts.string(),
          instance_identity: instanceIdentityConfigSchema,
          default_database: ts.string(),
          request_timeout: ts.number(),
          readonly: clickHouseReadOnlyLevelSchema,
          cluster: clickHouseClusterConfigSchema,
          query_settings: clickHouseQuerySettingsConfigSchema,
          compression: ts.boolean(),
          max_server_connections: ts.number({ minimum: 1 }),
          max_client_connections: ts.number({ minimum: 1 }),
        },
        { required: ['hosts', 'instance_identity'] },
      ),
    }),
  ),
);

/** Union of all supported database configs, keyed by database type. */
export type DBConfig = DBConfigClickHouse;

export const dbConfigSchema = ts.exact<DBConfig>()(ts.oneOf([dbConfigClickhouseSchema]));
