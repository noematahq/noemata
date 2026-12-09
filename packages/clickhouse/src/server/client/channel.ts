import http from 'node:http';
import https from 'node:https';
import {
  ClickHouseLogLevel,
  createClient,
  type ClickHouseClient as NativeClickHouseClient,
} from '@clickhouse/client';
import {
  DEFAULT_CLICKHOUSE_COMPRESSION,
  NOEMATA_TABLE_PREFIX,
} from '@noemata/app-config/config/db/db_config.ts';
import type { DBChannel, DBClientOptions } from '@noemata/client/types.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { LocalCoordinator } from '@noemata/std/server/coordination/local_coordinator.ts';

import { collectErrorMessages } from '@noemata/std/error.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { suppressOutgoingRequestSpans } from '@noemata/telemetry';
import { KeeperMapCoordinator } from '../coordination/keeper_map_coordinator.ts';
import { isKeeperConflictError } from '../../shared/clickhouse_errors.ts';
import { createRequestLimiter, type RequestLimiter } from '../../shared/db/request_limiter.ts';
import { clientResultCompression } from '../../shared/db/result_transport.ts';
import { CLICKHOUSE_APPLICATION } from './client_identity.ts';
import { deriveIdleSocketTTL, probeKeepAliveTimeout } from './keep_alive_timeout.ts';
import { ClickHouseConnection } from './connection.ts';
import { observeClickHouseHTTPPhases } from './http_phase_observer.ts';
import { instrumentClickHouseClient } from './instrumented_client.ts';

/** Claims and leases through the KeeperMap coordinator. */
const COORDINATION: DBWork = { kind: 'coordination' };

/** A {@link DBChannel} shared by connections to one ClickHouse address. */
export class ClickHouseChannel implements DBChannel {
  private readonly options: ClickHouseAddress;
  private readonly compression: boolean;
  private readonly clientsByAuth = new Map<string, NativeClickHouseClient>();
  /**
   * Returns the coordinator for connections that use `auth`, or `null` when
   * the channel has none. A KeeperMap coordinator sends its statements with
   * `auth`. A local coordinator is the same object for every account.
   */
  private readonly coordinatorFor: (auth: AnyAuth) => Coordinator | null;
  /** HTTP agent shared by native clients for this address. */
  private readonly agent: http.Agent;
  /** Request limiter for this channel. `undefined` disables the limit. */
  private readonly limiter: RequestLimiter | undefined;
  private readonly stopObservingHTTPPhases: () => void;
  /** Restores automatic client-span instrumentation for this address on close. */
  private readonly stopSuppressingRequestSpans: () => void;
  /** How long a pooled socket may sit idle before we stop trusting it. */
  private readonly idleSocketTtl: number;
  public readonly address: string;

  /** Opens a channel after probing keep-alive settings; null uses only the probe deadline. */
  static async open(
    options: ClickHouseAddress,
    signal: AbortSignal | null,
  ): Promise<ClickHouseChannel> {
    const timeout = await probeKeepAliveTimeout(options.hosts, signal);
    signal?.throwIfAborted();
    return new ClickHouseChannel(options, timeout);
  }

  constructor(options: ClickHouseAddress, advertisedKeepAliveMs?: number) {
    this.options = options;
    this.compression = options.compression ?? DEFAULT_CLICKHOUSE_COMPRESSION;
    this.address = new URL(options.hosts).origin;
    const secure = new URL(options.hosts).protocol === 'https:';
    // Keep enough sockets for exempt work while the limiter controls query concurrency.
    const maxSockets = (options.max_server_connections ?? DEFAULT_MAX_SOCKETS) + SOCKET_HEADROOM;
    this.idleSocketTtl = deriveIdleSocketTTL(advertisedKeepAliveMs);
    const agentOptions = { keepAlive: true, maxSockets, timeout: this.idleSocketTtl };
    this.agent = secure ? new https.Agent(agentOptions) : new http.Agent(agentOptions);
    this.limiter =
      options.max_server_connections !== undefined
        ? createRequestLimiter(options.max_server_connections)
        : undefined;
    this.stopObservingHTTPPhases = observeClickHouseHTTPPhases(options.hosts);
    // Engine, relay, and instrumented-client spans cover statements to this address.
    this.stopSuppressingRequestSpans = suppressOutgoingRequestSpans(this.address);
    this.coordinatorFor = this.createCoordinators(options.coordination);
  }

  private createCoordinators(
    coordination: ClickHouseCoordination,
  ): (auth: AnyAuth) => Coordinator | null {
    if (coordination === 'none') {
      return () => null;
    }
    if ('local' in coordination) {
      const local = new LocalCoordinator({ directory: coordination.local.directory });
      return () => local;
    }
    const { database } = coordination.clickhouse_keeper;
    // A KeeperMap coordinator keeps no state, so each connection gets its own.
    return (auth) =>
      new KeeperMapCoordinator({
        // Bind the client to `default`; the coordinator database may not exist yet.
        client: instrumentClickHouseClient(this.getOrCreateClient(auth, ADMIN_DATABASE), {
          work: COORDINATION,
          database,
          // The coordinator reads a lost compare-and-set race as an outcome.
          expectedError: isKeeperConflictError,
        }),
        prefix: NOEMATA_TABLE_PREFIX,
        database,
      });
  }

  private getOrCreateClient(auth: AnyAuth, database: string): NativeClickHouseClient {
    const key = `${database}\n${stringify(auth)}`;
    const existing = this.clientsByAuth.get(key);
    if (existing) {
      return existing;
    }

    const base = this.clientOptions(database);
    let client: NativeClickHouseClient;

    if ('username' in auth) {
      client = createClient({
        ...base,
        username: auth.username,
        password: auth.password,
      });
    } else if ('bearer_token' in auth) {
      client = createClient({ ...base, access_token: auth.bearer_token });
    } else {
      throw new Error('ClickHouse database does not support API key authentication.');
    }

    this.clientsByAuth.set(key, client);
    return client;
  }

  /** Builds options for a client on this channel. */
  private clientOptions(database: string, { pooled }: { pooled: boolean } = { pooled: true }) {
    return {
      url: this.options.hosts,
      ...(this.options.request_timeout !== undefined
        ? { request_timeout: this.options.request_timeout * 1000 }
        : {}),
      database,
      application: CLICKHOUSE_APPLICATION,
      ...(pooled ? { http_agent: this.agent } : {}),
      // Per-client idle timers can destroy a socket another client borrowed from the agent.
      // The shared agent owns idle timeouts; each request still sets its own active timeout.
      keep_alive: { idle_socket_ttl: pooled ? 0 : this.idleSocketTtl },
      compression: clientResultCompression(this.compression),
      // Aborted queries are expected; callers receive real failures as errors.
      log: { level: ClickHouseLogLevel.OFF },
    };
  }

  async ping(): Promise<{ success: true } | { success: false; error: string }> {
    const client = createClient(this.clientOptions(ADMIN_DATABASE, { pooled: false }));
    try {
      const result = await client.ping();
      return result.success
        ? { success: true }
        : { success: false, error: connectionFailureReason(result.error) };
    } catch (error) {
      return { success: false, error: connectionFailureReason(error) };
    } finally {
      await client.close();
    }
  }

  as(options: DBClientOptions): ClickHouseConnection {
    return new ClickHouseConnection({
      auth: options.auth,
      client: this.getOrCreateClient(options.auth, options.database),
      limiter: this.limiter,
      // Bind admin work to `default`, including operations on the caller's database.
      adminClient: this.getOrCreateClient(options.auth, ADMIN_DATABASE),
      database: options.database,
      hosts: this.options.hosts,
      compression: this.compression,
      coordination: this.coordinatorFor(options.auth),
    });
  }

  async close(): Promise<void> {
    this.stopObservingHTTPPhases();
    this.stopSuppressingRequestSpans();
    const clients = [...this.clientsByAuth.values()];
    this.clientsByAuth.clear();
    await Promise.all(clients.map((client) => client.close()));
    this.agent.destroy();
  }
}

/** Returns the first available error message for a failed connection. */
export function connectionFailureReason(error: unknown): string {
  return collectErrorMessages(error)[0] ?? 'connection failed';
}

/**
 * The coordinator of a channel's connections. `clickhouse_keeper` names the
 * deployment database of the KeeperMap coordination table. Each connection
 * reads and writes the table with its own account.
 */
export type ClickHouseCoordination =
  'none' | { clickhouse_keeper: { database: string } } | { local: { directory: string } };

/** ClickHouse address and connection-level settings shared by its clients. */
export interface ClickHouseAddress {
  /** Native HTTP request timeout in seconds; omitted values use the client default. */
  request_timeout?: number;
  hosts: string;
  /** Selects local coordination, ClickHouse KeeperMap coordination, or no coordinator. */
  coordination: ClickHouseCoordination;
  /** Maximum concurrent queries across clients for this address. Unset disables the limit. */
  max_server_connections?: number;
  /**
   * Whether ClickHouse gzip-compresses results sent to clients on this channel
   * (`db.clickhouse.compression`). Unset selects {@link DEFAULT_CLICKHOUSE_COMPRESSION}.
   */
  compression?: boolean;
}

/** Admin queries use the `default` database. */
const ADMIN_DATABASE = 'default';

/** Sockets the shared pool keeps beyond the budget, for exempt work. */
const SOCKET_HEADROOM = 8;

/** The driver's own default, kept when no budget says otherwise. */
const DEFAULT_MAX_SOCKETS = 10;
