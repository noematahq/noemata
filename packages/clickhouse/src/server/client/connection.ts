import type { Readable } from 'node:stream';
import { ClickHouseError } from '@clickhouse/client';
import { SpanKind } from '@opentelemetry/api';
import type { DBConnection, DBExecParams } from '@noemata/client/types.ts';
import { QUERY_KIND_HEADER, declaredQueryKind, type DBWork } from '@noemata/std/db_work.ts';
import type { DBProxyTiming } from '@noemata/std/db_proxy_timing.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import {
  withActiveSpan,
  formatStatement,
  extractDbOperation,
  dbLogComment,
  relayedAttribution,
  METER_SCOPE_DB,
} from '@noemata/telemetry';
import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_DB_NAMESPACE,
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_NOEMATA_DB_QUERY_ID,
  DB_SYSTEM_CLICKHOUSE,
  workAttributes,
} from '@noemata/telemetry/semconv';
import type { ClickHouseReadOnlyLevel } from '@noemata/specs/model/db/clickhouse_query_settings.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { ClickHouseClientDispatch } from '../../shared/db/client_dispatch.ts';
import { clickhouseResourceSQL, type ResourceSQL } from '../../shared/db/resources/resource_sql.ts';
import { governed, type RequestLimiter } from '../../shared/db/request_limiter.ts';
import { readOnlyQuerySettings } from '../../shared/db/read_only_settings.ts';
import type { ClickHouseFetch } from '../../shared/db/create_clickhouse_db_runtime.ts';
import { applyResultCompression } from '../../shared/db/result_transport.ts';
import { toSafeIdentifier } from '../../shared/to_safe_identifier.ts';
import { KeeperMapCoordinator } from '../coordination/keeper_map_coordinator.ts';
import { ClickHouseClientAuth } from './auth.ts';
import { CLICKHOUSE_APPLICATION } from './client_identity.ts';
import { instrumentClickHouseClient } from './instrumented_client.ts';
import { ClickHouseClientStorage } from './storage/storage.ts';

/** Upstream response and proxy timing measurements. */
export interface ProxiedResponse {
  response: globalThis.Response;
  timing: DBProxyTiming;
}

/** Database listing and drop operations. */
const ADMIN: DBWork = { kind: 'admin' };
/** Work performed by Noemata's file store and unique-key tables. */
const FILE_STORE: DBWork = { kind: 'file_store' };

/** Connection that applies one credential to a shared {@link ClickHouseChannel}. */
export class ClickHouseConnection implements DBConnection {
  private readonly client: ClickHouseClientLike;
  /** Client bound to ClickHouse's `default` database for admin statements. */
  private readonly adminClient: ClickHouseClientLike;
  private readonly database: string;
  private readonly hosts: string;
  private readonly compression: boolean;
  private readonly limiter: RequestLimiter | undefined;
  private readonly credential: AnyAuth;
  /**
   * The coordinator for this connection, or `null` when the channel has none.
   * A KeeperMap coordinator runs its statements with this connection's
   * credentials. A local coordinator is shared by every connection.
   */
  public readonly coordination: Coordinator | null;
  public readonly auth: ClickHouseClientAuth;
  /**
   * Statements that install database resources, run with this connection's
   * credentials and without the engine's read-only settings.
   */
  public readonly resources: ResourceSQL;
  /** Transport that applies the channel's request limit. */
  public readonly dispatch: ClickHouseClientDispatch<Readable>;

  constructor(options: {
    auth: AnyAuth;
    database: string;
    client: ClickHouseClientLike;
    adminClient: ClickHouseClientLike;
    hosts: string;
    /** Whether ClickHouse gzip-compresses results for this connection's `fetch` and relayed requests. */
    compression: boolean;
    /** The channel's budget. Undefined when unconfigured. */
    limiter: RequestLimiter | undefined;
    /** The channel's coordinator for `auth`. */
    coordination: Coordinator | null;
  }) {
    this.client = options.client;
    this.database = options.database;
    this.adminClient = options.adminClient;
    this.hosts = options.hosts;
    this.compression = options.compression;
    this.credential = options.auth;
    this.limiter = options.limiter;
    this.dispatch = new ClickHouseClientDispatch(this.client, this.limiter);

    // Storage uses the instrumented client for spans and query metadata.
    // The request limiter covers query dispatch only.
    const database = options.database;
    // Read-only accounts may not change settings, including instrumentation's log_comment.
    this.auth = new ClickHouseClientAuth(this.client);
    this.resources = clickhouseResourceSQL(
      instrumentClickHouseClient(this.client, { work: ADMIN, database }),
    );
    this.coordination = options.coordination;
  }

  /** Creates the KeeperMap coordination table when this connection uses KeeperMap. */
  async ensureCoordinationSchema(signal: AbortSignal): Promise<void> {
    if (this.coordination instanceof KeeperMapCoordinator) {
      await this.coordination.ensureSchema(signal);
    }
  }

  storage(deployment: string): ClickHouseClientStorage {
    return new ClickHouseClientStorage(
      instrumentClickHouseClient(this.client, { work: FILE_STORE, database: this.database }),
      {
        username: 'username' in this.credential ? this.credential.username : null,
        database: deployment,
        coordination: this.coordination,
      },
    );
  }

  async exec(
    params: DBExecParams & {
      clickhouse_settings?: Record<string, string | number | boolean | undefined>;
    },
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<{ stream: Readable }> {
    const operation = extractDbOperation(params.query);
    const statement = formatStatement(params.query, params.query_params);
    return withActiveSpan(
      operation ?? 'clickhouse.exec',
      {
        scope: METER_SCOPE_DB,
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE,
          [ATTR_DB_NAMESPACE]: this.database,
          ...workAttributes(work),
          ...(operation ? { [ATTR_DB_OPERATION_NAME]: operation } : {}),
          ...(statement ? { [ATTR_DB_QUERY_TEXT]: statement } : {}),
        },
      },
      () => this.dispatch.exec(params, work, signal),
    );
  }

  async listDatabases(signal: AbortSignal | null): Promise<string[]> {
    return governed(
      this.limiter,
      async () => {
        const result = await this.adminClient.query({
          query: 'SELECT name FROM system.databases',
          format: 'JSONEachRow',
          ...(signal ? { abort_signal: signal } : {}),
        });
        const rows = await result.json<{ name: string }>();
        return rows.map((row) => row.name);
      },
      { signal, work: ADMIN },
    );
  }

  async dropDatabase(name: string, signal: AbortSignal | null): Promise<void> {
    await governed(
      this.limiter,
      () =>
        this.adminClient.command({
          query: `DROP DATABASE IF EXISTS ${toSafeIdentifier(name, 'database')}`,
          ...(signal ? { abort_signal: signal } : {}),
        }),
      { signal, work: ADMIN },
    );
  }

  /**
   * The versions that the replicas of `cluster` report, such as
   * `['26.6.1.2455']`, or the connected server's version when `cluster` is
   * `null`. A cluster that does not exist, or a read the account's grants
   * refuse (`clusterAllReplicas` needs `REMOTE`), falls back to the connected
   * server's version.
   */
  async serverVersions(cluster: string | null, signal: AbortSignal | null): Promise<string[]> {
    const read = (query: string, params: Record<string, string>) =>
      governed(
        this.limiter,
        async () => {
          const result = await this.adminClient.query({
            query,
            query_params: params,
            format: 'JSONEachRow',
            ...(signal ? { abort_signal: signal } : {}),
          });
          const rows = await result.json<{ version: string }>();
          return rows.map((row) => row.version);
        },
        { signal, work: ADMIN },
      );
    const own = 'SELECT version() AS version';
    if (cluster === null) {
      return read(own, {});
    }
    try {
      return await read(
        'SELECT DISTINCT version() AS version FROM clusterAllReplicas({cluster:String}, system.one)',
        { cluster },
      );
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof ClickHouseError)) {
        throw error;
      }
      return read(own, {});
    }
  }

  /**
   * A `fetch` that sends this connection's credentials and result coding. The
   * engine uses it for the requests the driver does not make, such as a query
   * with external tables.
   */
  readonly fetch: ClickHouseFetch = async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    this.setCredentialHeaders(headers);
    applyResultCompression(url, headers, this.compression);
    return fetch(url, { ...init, headers });
  };

  private setCredentialHeaders(headers: Headers): void {
    if ('username' in this.credential) {
      headers.set('x-clickhouse-user', this.credential.username);
      if (this.credential.password) {
        headers.set('x-clickhouse-key', this.credential.password);
      }
    } else if ('bearer_token' in this.credential) {
      headers.set('authorization', `Bearer ${this.credential.bearer_token}`);
    } else {
      throw new Error('ClickHouse database does not support API key authentication.');
    }
  }

  /** Forwards an HTTP request to ClickHouse with this connection's credentials. */
  async request(request: {
    method: string;
    search: string;
    headers: Headers;
    body: Readable | string | Buffer | null;
    /** The `readonly` level of the forwarded statement (`db.clickhouse.readonly`). */
    readOnlyLevel: ClickHouseReadOnlyLevel;
    /** Aborts the upstream request when the proxy route's incoming request closes. */
    signal: AbortSignal;
  }): Promise<ProxiedResponse> {
    // Resolved once: the span reports the kind it was scheduled on, so a slow
    // relayed query can be attributed to its class without a child queue span
    // (which exists only when it actually waited).
    const work: DBWork = { kind: declaredQueryKind(request.headers.get(QUERY_KIND_HEADER)) };
    return withActiveSpan(
      'clickhouse.proxy',
      {
        scope: METER_SCOPE_DB,
        kind: SpanKind.CLIENT,
        attributes: {
          [ATTR_DB_SYSTEM_NAME]: DB_SYSTEM_CLICKHOUSE,
          [ATTR_HTTP_REQUEST_METHOD]: request.method,
          ...workAttributes(work),
          ...(this.database ? { [ATTR_DB_NAMESPACE]: this.database } : {}),
        },
      },
      async (span) => {
        const url = new URL(this.hosts);
        if (request.search) {
          const params = new URLSearchParams(request.search);
          for (const [key, value] of params) {
            url.searchParams.append(key, value);
          }
        }
        // Copy the browser's query ID to the proxy span for `system.query_log` correlation.
        const relayedQueryId = url.searchParams.get('query_id');
        if (relayedQueryId) {
          span.setAttribute(ATTR_NOEMATA_DB_QUERY_ID, relayedQueryId);
        }
        if (this.database && !url.searchParams.has('database')) {
          url.searchParams.set('database', this.database);
        }
        // POST body queries are writable by default. `set` replaces any value
        // the caller put in the search params.
        for (const [key, value] of Object.entries(readOnlyQuerySettings(request.readOnlyLevel))) {
          url.searchParams.set(key, String(value));
        }
        // The server tag names the component and kind and carries valid
        // attribution from the browser's tag. The browser's `query_id` remains
        // in the search params.
        url.searchParams.set(
          'log_comment',
          dbLogComment(work, relayedAttribution(url.searchParams.get('log_comment'))),
        );

        const headers = new Headers(request.headers);
        headers.delete('host');
        headers.delete('content-length');
        headers.delete('authorization');
        // `body` is whatever the caller decoded, so an inbound `content-encoding`
        // no longer describes it — a server that decompressed the request would
        // otherwise have ClickHouse try to gunzip plaintext (`CANNOT_DECOMPRESS`).
        // Nothing here re-encodes, so the body always goes up as identity.
        headers.delete('content-encoding');
        // Replaces the browser's `accept-encoding`, which can list `zstd`. The
        // relay streams the fetch-decoded body onward after dropping
        // `content-encoding`, so it must request a coding the runtime decodes.
        applyResultCompression(url, headers, this.compression);
        // Set the relay's user agent; Node's `fetch` defaults to `node`.
        headers.set('user-agent', CLICKHOUSE_APPLICATION);
        headers.delete('x-clickhouse-user');
        headers.delete('x-clickhouse-key');
        headers.delete('x-clickhouse-access-token');

        this.setCredentialHeaders(headers);

        // A relayed query is scheduled like any other, on the kind the browser's
        // own channel declared. Released on headers rather than on drain: the
        // body streams onward to the browser outside this call, and holding the
        // permit for that would need the release threaded through the response.
        //
        // The permit is taken inside `governed`, so `dispatchedAt` divides the
        // queue wait from the upstream request itself. The client cannot
        // measure either one from its own side of the relay.
        const requestedAt = performance.now();
        let dispatchedAt = requestedAt;
        const response = await governed(
          this.limiter,
          () => {
            dispatchedAt = performance.now();
            return fetch(url, {
              method: request.method,
              headers,
              body: request.body,
              duplex: 'half',
              signal: request.signal,
            } as RequestInit);
          },
          { signal: request.signal, work },
        );
        return {
          response,
          timing: {
            queueS: (dispatchedAt - requestedAt) / 1000,
            upstreamS: (performance.now() - dispatchedAt) / 1000,
          },
        };
      },
    );
  }
}
