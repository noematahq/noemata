import type { Readable } from 'node:stream';
import type { DBConfig } from '@noemata/app-config/config/db/db_config.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import type { DBWork } from '@noemata/std/db_work.ts';
import type { DBClientAuth } from './auth/db_client_auth.ts';
import type { DBClientStorage } from './storage/db_client_storage.ts';

/** Credentials and the query database for a connection. */
export interface DBClientOptions {
  auth: AnyAuth;
  database: string;
}

/** A statement to execute, with optional bound query parameters. */
export interface DBExecParams {
  query: string;
  query_params?: Record<string, unknown>;
}

/** Database channels available to one Node process or browser page. */
export interface DBChannels {
  /** The channel for `db`'s address, opening it on first use. */
  for(db: DBConfig): Promise<DBChannel>;
  /** Close every channel and release what they hold. */
  close(): Promise<void>;
}

/** Routes requests to one database address and governs their concurrency. */
export interface DBChannel {
  /** The endpoint this channel routes to, as an origin. */
  readonly address: string;
  /**
   * A view of the channel for one credential and one target, sharing its
   * governance.
   *
   * The target is a parameter rather than channel state because a channel is
   * keyed by address and several deployments can share an address — binding a
   * database here would let whichever config opened the channel decide what
   * every later request reads.
   */
  as(options: DBClientOptions): DBConnection;
  /**
   * Test connectivity to the database. Does not require authentication.
   *
   * Returns `{ success: true }` if the server is reachable, or
   * `{ success: false; error: string }` with a human-readable reason.
   */
  ping(): Promise<{ success: true } | { success: false; error: string }>;
  /** Release pooled resources (native clients, sockets) held by this channel. */
  close(): Promise<void>;
}

/** A database connection with one credential and one query database. */
export interface DBConnection {
  auth: DBClientAuth;
  /** Returns storage for tables in the deployment database. */
  storage(deployment: string): DBClientStorage;
  /**
   * Execute a raw statement, returning the response body as a stream. The
   * caller is responsible for consuming (or draining) the stream.
   *
   * `work` says what the statement is for, which is what the channel schedules
   * on. `signal` is the statement's lifetime — `null` where there genuinely is
   * none, such as a one-shot CLI command.
   */
  exec(
    params: DBExecParams,
    work: DBWork,
    signal: AbortSignal | null,
  ): Promise<{ stream: Readable }>;
  /**
   * Names of the databases (namespaces) that currently exist on the database.
   * `signal` as on {@link exec} — `null` where there genuinely is no lifetime.
   */
  listDatabases(signal: AbortSignal | null): Promise<string[]>;
  /** Drop a database (and everything in it) if it exists. */
  dropDatabase(name: string, signal: AbortSignal | null): Promise<void>;
}
