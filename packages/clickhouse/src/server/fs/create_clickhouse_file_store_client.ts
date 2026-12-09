import type {
  FileStoreClient,
  FileStoreBulkOptions,
  FileStoreBulkResultOf,
  FileStoreDeleteOptions,
  FileStoreDeleteResult,
  FileStoreDeletion,
  FileStoreDeletionSoft,
  FileStoreEntryOptions,
  FileStoreEntryResult,
  FileStoreExistsOptions,
  FileStoreExistsResult,
  FileStoreFindOptions,
  FileStoreFindResult,
  FileStoreFindResultWithSoftDeletions,
  FileStoreNamespace,
  FileStoreOperation,
  FileStoreOperationResultOf,
  FileStoreReadOptions,
  FileStoreReadResult,
  FileStoreSearchOptions,
  FileStoreSearchResult,
  FileStoreVersion,
  FileStoreVersionOptions,
  FileStoreVersionResult,
  FileStoreWriteOptions,
  FileStoreWriteResult,
} from '@noemata/cwd/file_store';
import {
  FileStoreNotInitializedError,
  HARD_DELETED,
  NOT_DELETED,
  SHARED_NAMESPACE,
} from '@noemata/cwd/file_store';
import type { FileEncryption, KeyID } from '@noemata/cwd/file_store/encryption';
import {
  assertContentsKind,
  FileNotFoundError,
  StaleContentError,
  throwBulkErrors,
  contentKindForPath,
} from '@noemata/cwd/file_system';
import type { FileContents, FileEntry } from '@noemata/cwd/file_system';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { areaForPath, areaScope, assertFileStoreAreas } from '@noemata/cwd/file_store/areas';
import type { RevisionReadResult } from '@noemata/cwd/working_directory/revision';
import {
  getMeter,
  METER_SCOPE_DB,
  METRIC_FS_BYTES,
  METRIC_FS_OPERATION_DURATION,
  SECONDS_BUCKET_BOUNDARIES,
  activeComponent,
  errorTypeOf,
  withActiveSpan,
  type Attributes,
} from '@noemata/telemetry';
import {
  ATTR_ERROR_TYPE,
  ATTR_NOEMATA_COMPONENT,
  ATTR_NOEMATA_FS_AREA,
  ATTR_NOEMATA_FS_AREAS,
  ATTR_NOEMATA_FS_BYTES_READ,
  ATTR_NOEMATA_FS_BYTES_WRITTEN,
  ATTR_NOEMATA_FS_DIRECTION,
  ATTR_NOEMATA_FS_FILES_READ,
  ATTR_NOEMATA_FS_FILES_WRITTEN,
  ATTR_NOEMATA_FS_OPERATION,
  ATTR_NOEMATA_FS_OPERATIONS,
  ATTR_NOEMATA_FS_PATHS,
} from '@noemata/telemetry/semconv';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import {
  QUERY_PARAMETER_BATCH_CONCURRENCY,
  batchQueryParameters,
} from '../client/query_parameter_batches.ts';
import { isDatabaseNotFoundError, isTableNotFoundError } from '../../shared/clickhouse_errors.ts';
import { fileStoreAreaFingerprint } from './file_store_area_fingerprint.ts';
import { compileFileStoreAreaSQL } from './compile_file_store_area_sql.ts';
import {
  fileStoreExcludedAreas,
  fileStoreNamespaceAreas,
  fileStorePathAreas,
} from './file_store_area_filter.ts';
import type {
  DeleteSlotWithVersion,
  EntrySlotWithVersion,
  ErroredSlot,
  ExistsSlotWithVersion,
  InitialDeleteSlot,
  InitialEntrySlot,
  InitialExistsSlot,
  InitialFindSlot,
  InitialReadSlot,
  InitialSearchSlot,
  InitialVersionSlot,
  InitialWriteSlot,
  ReadSlotWithVersionAndBlob,
  ResolvedSlot,
  ResolvedSlotSuccess,
  WriteSlotWithVersion,
} from './clickhouse_file_store_operation.ts';
import {
  AreaOutsideSharedNamespaceError,
  VersionInExpiringAreaError,
} from './clickhouse_file_store_errors.ts';
import type { FileStoreSchemaTarget } from './file_store_schema_upgrade.ts';
import { compilePathFilterSql } from './compile_path_filter_sql.ts';
import { createRankedVersionsQueryByPath } from './create_ranked_versions_query_by_path.ts';
import type { RankedVersionsByVersionRequestRow } from './create_ranked_versions_query_by_version_request.ts';
import { createRankedVersionsQueryByVersionRequest } from './create_ranked_versions_query_by_version_request.ts';
import type { ReadBlob } from './read_blob.ts';
import type { FileVersionRow } from './file_store_tables.ts';
import type { PreflightedDeleteSlot, PreflightedWriteSlot } from './validate_conditions.ts';
import { isPreflighted, validatePreflightConditions } from './validate_conditions.ts';
import {
  createVersionRequestKey,
  type ClickHouseFileStoreVersionRequest,
} from './version_request.ts';

export interface ClickHouseFileStoreClientOptions {
  client: ClickHouseClientLike;
  prefix: string;
  /** The username `encryption` picks a key for, or `null` when the credentials have no username. */
  username: string | null;
  encryption: FileEncryption | null;
  /**
   * Serializes `ifAbsent` creates across this process (or, with a distributed
   * backend, across instances). `null` is a deliberate "preflight only" — the
   * documented best-effort stance decides alone.
   */
  coordination: Coordinator | null;
  /**
   * Path-pattern policies: retention (rendered into the tables' `TTL` clauses)
   * and index exclusion. Usually {@link import('@noemata/cwd/file_store/areas').DEFAULT_FILE_STORE_AREAS}.
   */
  areas: readonly FileStoreArea[];
  database: string;
}

/**
 * How long an `ifAbsent` claim dedupes concurrent creators. Long enough to
 * cover preflight plus the batched inserts; short enough that a create whose
 * insert failed frees its path quickly.
 */
const CREATE_CLAIM_TTL_MS = 5_000;

/**
 * The version of the DDL {@link ClickHouseFileStoreClient.ensureSchema} applies —
 * the tables, their columns, and the shape of the TTL clauses. Bump it when
 * that DDL changes in a way existing deployments must receive; an instance
 * whose binary targets a newer version than the deployment's marker claims
 * the upgrade, and one older than the marker refuses to schedule (see
 * `upgradeFileStoreSchema`). Area *policy* (which patterns expire, after how
 * long) rides in the target's fingerprint rather than in this version.
 */
const CLICKHOUSE_FILE_STORE_SCHEMA_VERSION = 2;

const TEXT_DECODER = new TextDecoder();
const TEXT_ENCODER = new TextEncoder();

const fsMeter = getMeter(METER_SCOPE_DB);
const fsOperationDuration = fsMeter.histogram(METRIC_FS_OPERATION_DURATION, {
  description: 'Duration of a file-store call',
  unit: 's',
  advice: { explicitBucketBoundaries: SECONDS_BUCKET_BOUNDARIES },
});
const fsBytes = fsMeter.counter(METRIC_FS_BYTES, {
  description: 'Bytes a file-store call read (stored) or wrote (plaintext)',
  unit: 'By',
});

/** The name a file-store call's span carries: the one operation kind it holds, or `bulk` when it mixes them. */
function bulkOperationName(options: FileStoreBulkOptions): string {
  const kinds = new Set(options.map((op) => Object.keys(op)[0]!));
  return kinds.size === 1 ? [...kinds][0]! : 'bulk';
}

/**
 * What one file-store call moved, per area: the blobs it returned (stored
 * bytes, base64 for binary and encrypted contents) and the contents it wrote
 * (plaintext bytes). Accumulated by the phases and reported once on the call's
 * span and the byte counter, so a bulk of many writes is one record per area.
 */
class FileStoreCallStats {
  readonly readByArea = new Map<string, number>();
  readonly writtenByArea = new Map<string, number>();
  filesRead = 0;
  filesWritten = 0;
  private readonly areas: readonly FileStoreArea[];

  constructor(areas: readonly FileStoreArea[]) {
    this.areas = areas;
  }

  read(path: string, bytes: number): void {
    this.filesRead += 1;
    this.accumulate(this.readByArea, path, bytes);
  }

  written(path: string, bytes: number): void {
    this.filesWritten += 1;
    this.accumulate(this.writtenByArea, path, bytes);
  }

  private accumulate(target: Map<string, number>, path: string, bytes: number): void {
    const area = areaForPath(this.areas, path)?.id ?? '';
    target.set(area, (target.get(area) ?? 0) + bytes);
  }
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) {
    total += value;
  }
  return total;
}

/**
 * ClickHouse-backed `FileStoreClient`.
 *
 * Two tables: `{prefix}_file_versions` (one row per (path, namespace, version),
 * `ReplacingMergeTree`), and `{prefix}_file_blobs` (content addressed; MergeTree,
 * treated as immutable — duplicate inserts of the same hash are wasteful but
 * correct).
 *
 * **All operations route through `bulk()`**: singular methods are thin wrappers
 * that delegate as a one-element bulk. `bulk()` batches each phase:
 *
 * 1. **Claim create-only paths** through the coordinator (when configured).
 * 2. **Read phase (parallel SELECTs):**
 *    - `fetchVersions` — version rows for write/delete preflight + entry + exists.
 *    - `fetchReadVersionsAndBlobs` — resolve versions, then fetch exact blobs.
 *    - `executeFinds` / `executeSearches` — independent per-op queries.
 * 3. **Validate preflight** — the version read follows claim acquisition, so it
 *    observes earlier creators without a second lookup. Failed `ifMatch` /
 *    `ifAbsent` conditions become `ErroredSlot` results.
 * 4. **Write phase (sequential INSERTs):**
 *    - `insertWriteBlobs` — one INSERT for all write blobs.
 *    - `insertVersionRows` — one INSERT for all version rows (writes + delete tombstones + version ops).
 *
 * **Best-effort CAS**: ClickHouse has no native compare-and-swap. A concurrent
 * writer can land between preflight and insert; batching widens that window.
 * Safe for single-writer namespaces (e.g. `~username`); not safe under
 * concurrent writers to a shared namespace.
 *
 * **Per-op error isolation**: a failed preflight only fails its own slot —
 * unrelated ops in the same bulk still execute.
 *
 * **Namespace fallthrough is naive**: ranking orders by the namespace filter
 * only, so with `namespace = null` tied rows resolve in undefined order — to
 * be revisited.
 */
export class ClickHouseFileStoreClient implements FileStoreClient {
  /**
   * Fetches immutable content by hash and path. The blob table stores each
   * blob once for all namespaces. An entry is read only when a version row in
   * `namespace` has the entry's path and hash.
   */
  async readRevisions(
    namespace: FileStoreNamespace,
    entries: readonly FileEntry[],
    signal: AbortSignal,
  ): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return this.traced(
      'read_revisions',
      { operations: entries.length, paths: entries.map((entry) => entry.path) },
      async (stats) => {
        const byIdentity = await this.fetchBlobs(entries, namespace, signal, stats);
        return this.resolveRevisions(entries, byIdentity);
      },
    );
  }

  private resolveRevisions(
    entries: readonly FileEntry[],
    byIdentity: Map<string, ReadBlob>,
  ): RevisionReadResult[] {
    return entries.map((entry) => {
      const row = byIdentity.get(JSON.stringify([entry.path, entry.hash]));
      if (!row) {
        return {
          error: new FileNotFoundError(`Revision unavailable: ${entry.path} (${entry.hash})`),
        };
      }
      try {
        return {
          file: { ...entry, contents: this.decodeContents(row.key_id, entry.path, row.contents) },
        };
      } catch (error) {
        return { error: error instanceof Error ? error : new Error(String(error)) };
      }
    });
  }

  /**
   * Fetches the blobs of `entries`. With a `listedIn` namespace, it returns
   * only the blobs whose path and hash a version row in that namespace has.
   * The caller passes `null` when it read the entries from the version rows
   * itself.
   */
  private async fetchBlobs(
    entries: readonly Pick<FileEntry, 'path' | 'hash'>[],
    listedIn: FileStoreNamespace | null,
    signal: AbortSignal,
    stats: FileStoreCallStats,
  ): Promise<Map<string, ReadBlob>> {
    // A repeated entry in two batches would be fetched and counted twice.
    const unique = new Map(
      entries.map((entry) => [JSON.stringify([entry.path, entry.hash]), entry]),
    );
    const batches = await mapConcurrent(
      batchQueryParameters([...unique.values()], (entry) => ({
        paths: entry.path,
        entryHashes: entry.hash,
      })),
      QUERY_PARAMETER_BATCH_CONCURRENCY,
      (batch) => this.fetchBlobBatch(batch.parameters, listedIn, signal),
    );
    const rows = batches.flat();
    for (const row of rows) {
      stats.read(row.path, Buffer.byteLength(row.contents));
    }
    return new Map(rows.map((row) => [JSON.stringify([row.path, row.hash]), row]));
  }

  /** Fetches blobs for the paired paths and hashes in one parameter batch. */
  private fetchBlobBatch(
    entries: { paths: string[]; entryHashes: string[] },
    listedIn: FileStoreNamespace | null,
    signal: AbortSignal,
  ): Promise<Array<ReadBlob & { path: string; hash: string }>> {
    const area = fileStorePathAreas(this.areas, entries.paths);
    const listed =
      listedIn === null
        ? ''
        : `AND (path, hash) IN (
            SELECT path, hash
            FROM {database:Identifier}.{versions:Identifier}
            WHERE ${area.sql}
              AND path IN {paths:Array(String)}
              AND namespace = {namespace:String}
              AND hash IN {hashes:Array(String)}
          )`;
    return this.withTable(() =>
      this.client
        .query({
          query: `SELECT path, hash, key_id, contents
        FROM {database:Identifier}.{table:Identifier}
        WHERE hash IN {hashes:Array(String)}
          AND ${area.sql}
          AND (path, hash) IN arrayZip({paths:Array(String)}, {entryHashes:Array(String)})
          ${listed}
        LIMIT 1 BY path, hash`,
          query_params: {
            database: this.database,
            table: this.blobsTable,
            versions: this.versionsTable,
            namespace: listedIn ?? '',
            hashes: [...new Set(entries.entryHashes)],
            ...area.parameters,
            ...entries,
          },
          format: 'JSONEachRow',
          abort_signal: signal,
        })
        .then((result) => result.json<ReadBlob & { path: string; hash: string }>()),
    );
  }
  private readonly client: ClickHouseClientLike;
  private readonly versionsTable: string;
  private readonly blobsTable: string;
  private readonly username: string | null;
  private readonly encryption: FileEncryption | null;
  private readonly coordination: Coordinator | null;
  private readonly areas: readonly FileStoreArea[];

  private readonly database: string;

  constructor(options: ClickHouseFileStoreClientOptions) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.prefix)) {
      throw new Error(`Invalid table prefix "${options.prefix}"`);
    }
    this.client = options.client;
    this.versionsTable = `${options.prefix}_file_versions`;
    this.blobsTable = `${options.prefix}_file_blobs`;
    this.username = options.username;
    this.encryption = options.encryption;
    this.coordination = options.coordination;
    this.areas = options.areas;
    assertFileStoreAreas(this.areas);
    this.database = options.database;
  }

  /**
   * What {@link ensureSchema} would leave behind: the DDL version plus a
   * fingerprint of the declared areas, so a retention change reaches deployed
   * tables exactly like a DDL change does.
   */
  get schemaTarget(): FileStoreSchemaTarget {
    // Earlier areas take precedence, so reordering policies must change the fingerprint.
    return {
      version: CLICKHOUSE_FILE_STORE_SCHEMA_VERSION,
      fingerprint: fileStoreAreaFingerprint(this.areas),
    };
  }

  /**
   * Run `callback`, reporting `UNKNOWN_TABLE` or `UNKNOWN_DATABASE` as
   * {@link FileStoreNotInitializedError}. A missing database surfaces first
   * (ClickHouse resolves the database before the table), so both codes mean
   * the same thing: nothing applied the schema. The client never creates the
   * tables on its own; only {@link ensureSchema} does.
   */
  private async withTable<T>(callback: () => Promise<T>): Promise<T> {
    try {
      return await callback();
    } catch (error) {
      if (isTableNotFoundError(error) || isDatabaseNotFoundError(error)) {
        throw new FileStoreNotInitializedError(this.database, { cause: error });
      }
      throw error;
    }
  }

  /**
   * Create the database and tables, and apply the declared area policies —
   * additive, idempotent DDL only (`IF NOT EXISTS`, `MODIFY COLUMN area`,
   * `MODIFY TTL`). Existing sort keys must already match this binary. A
   * deployment reaches it through `upgradeFileStoreSchema`, which `noemata
   * init` runs: one instance applies it whenever the store's marker lags
   * {@link schemaTarget}, which is how a TTL change reaches a deployed store.
   */
  async ensureSchema(): Promise<void> {
    await this.client.command({
      query: `CREATE DATABASE IF NOT EXISTS ${this.database}`,
    });

    const area = compileFileStoreAreaSQL(this.areas);
    const createVersions = this.client.command({
      query: `CREATE TABLE IF NOT EXISTS ${this.database}.${this.versionsTable}
(
  area            LowCardinality(String) MATERIALIZED ${area.sql},
  path            String,
  namespace       LowCardinality(String),
  hash            String,
  version         String,
  created_at      DateTime64(6) DEFAULT now64(6),
  -- None = 0, Soft = 1, Hard = 2
  deletion        UInt8 DEFAULT 0,
  _version        UInt64 DEFAULT toUInt64(toUnixTimestamp64Nano(now64(9))),
  -- Soft = 0, Hard = 1
  _deleted        UInt8 DEFAULT 0
)
ENGINE = ReplacingMergeTree(_version, _deleted)
ORDER BY (area, path, namespace, version)`,
      query_params: area.parameters,
    });

    const createBlobs = this.client.command({
      query: `CREATE TABLE IF NOT EXISTS ${this.database}.${this.blobsTable}
(
  area            LowCardinality(String) MATERIALIZED ${area.sql},
  path            String,
  namespace       LowCardinality(String),
  hash            String,
  key_id          String DEFAULT '',
  contents        String,
  text_contents   String DEFAULT '',
  embedding       Array(Float32) DEFAULT [],
  _written_at     DateTime64(6) DEFAULT now64(6),
  INDEX idx_text_contents text_contents TYPE tokenbf_v1(10240, 3, 0) GRANULARITY 1
)
ENGINE = MergeTree
ORDER BY (area, path, hash)
PRIMARY KEY (area, path)
SETTINGS index_granularity = 8192, index_granularity_bytes = 1048576`,
      query_params: area.parameters,
    });
    await Promise.all([createVersions, createBlobs]);

    // `CREATE TABLE IF NOT EXISTS` leaves an existing classifier alone. A default
    // expression change is metadata only: rows written from here on follow the
    // current areas, and stored rows keep the area they were written under.
    await Promise.all(
      [this.versionsTable, this.blobsTable].map((table) =>
        this.client.command({
          query: `ALTER TABLE ${this.database}.${table} MODIFY COLUMN area LowCardinality(String) MATERIALIZED ${area.sql}`,
          query_params: area.parameters,
        }),
      ),
    );

    // Pre-existing blob tables lack the TTL anchor; the column is additive and
    // cheap (a DEFAULT, materialized on merge for old rows). It must exist
    // before the blobs TTL references it; the versions TTL is independent.
    const anchorBlobs = this.client.command({
      query: `ALTER TABLE ${this.database}.${this.blobsTable} ADD COLUMN IF NOT EXISTS _written_at DateTime64(6) DEFAULT now64(6)`,
    });
    const ttl = this.areaTTLClauses();
    if (!ttl) {
      await anchorBlobs;
      return;
    }
    // MODIFY TTL replaces the whole expression, so re-running with the same
    // areas is a no-op and a changed retention lands on the next call.
    const versionsTTL = ttl('created_at');
    const blobsTTL = ttl('_written_at');
    await Promise.all([
      this.client.command({
        query: `ALTER TABLE ${this.database}.${this.versionsTable} MODIFY TTL ${versionsTTL.sql}`,
        query_params: versionsTTL.parameters,
      }),
      anchorBlobs.then(() =>
        this.client.command({
          query: `ALTER TABLE ${this.database}.${this.blobsTable} MODIFY TTL ${blobsTTL.sql}`,
          query_params: blobsTTL.parameters,
        }),
      ),
    ]);
  }

  /**
   * The tables' TTL expression as a function of the anchor column: one
   * `DELETE WHERE` term per expiring area, so rows outside
   * every area are never expired. `null` when no area expires — `MODIFY TTL`
   * is only issued when there is something to declare (removing a TTL is not
   * expressible idempotently and is out of scope).
   *
   * Version rows expire on `created_at` and blob rows on `_written_at`. The
   * two agree because every write under an expiring area inserts its blob
   * again (duplicates are tolerated), and `version` ops — the one path that
   * creates a version row without a blob — are refused inside expiring areas.
   */
  private areaTTLClauses(): ((anchor: string) => QueryObject) | null {
    const expiring = this.areas.flatMap((area, index) => {
      if (!('expire_after' in area.retention)) {
        return [];
      }
      const predicate = compilePathFilterSql({
        parameterPrefix: `area${index}_`,
        ...areaScope(this.areas, area),
      });
      return [
        {
          predicate: predicate ?? { sql: '1', parameters: {} },
          days: area.retention.expire_after.days,
        },
      ];
    });
    if (expiring.length === 0) {
      return null;
    }
    return (anchor: string) => ({
      sql: expiring
        .map(
          ({ predicate, days }) =>
            `${anchor} + toIntervalDay(${days}) DELETE WHERE ${predicate.sql}`,
        )
        .join(', '),
      parameters: Object.assign({}, ...expiring.map(({ predicate }) => predicate.parameters)),
    });
  }

  private resolveKeyID(path: string): KeyID {
    if (!this.encryption) {
      return '';
    }
    return this.encryption.resolveKeyID(path, this.username);
  }

  /**
   * The `contents` column value: plaintext for unencrypted text, base64 for
   * anything the JSON transport cannot carry raw — encrypted bytes and binary
   * contents alike. Which decoding applies is derived on read from `key_id`
   * plus the path's content kind, so no extra column is needed.
   */
  private encodeContents(
    keyID: KeyID,
    contents: FileContents,
  ): { stored: string; plaintextBytes: number } {
    const plaintext = 'string' in contents ? TEXT_ENCODER.encode(contents.string) : contents.binary;
    const plaintextBytes = plaintext.byteLength;
    if (keyID === '') {
      return {
        stored: 'string' in contents ? contents.string : Buffer.from(plaintext).toString('base64'),
        plaintextBytes,
      };
    }
    if (!this.encryption) {
      throw new Error(`Encryption required for keyID "${keyID}" but no FileEncryption configured`);
    }
    const ciphertext = this.encryption.encrypt(keyID, plaintext);
    return { stored: Buffer.from(ciphertext).toString('base64'), plaintextBytes };
  }

  private decodeContents(keyID: KeyID, path: string, stored: string): FileContents {
    const kind = contentKindForPath(path);
    if (keyID === '') {
      return kind === 'binary'
        ? { binary: new Uint8Array(Buffer.from(stored, 'base64')) }
        : { string: stored };
    }
    if (!this.encryption) {
      throw new Error(`Encryption required for keyID "${keyID}" but no FileEncryption configured`);
    }
    const plaintext = this.encryption.decrypt(keyID, new Uint8Array(Buffer.from(stored, 'base64')));
    return kind === 'binary' ? { binary: plaintext } : { string: TEXT_DECODER.decode(plaintext) };
  }

  bulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<{
    [K in keyof T]: T[K] extends FileStoreOperation
      ? { success: FileStoreOperationResultOf<T[K]> }
      : never;
  }>;
  bulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileStoreBulkResultOf<T>>;
  async bulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileStoreBulkResultOf<T>> {
    signal.throwIfAborted();
    return this.traced(
      bulkOperationName(options),
      {
        operations: options.length,
        paths: options.flatMap((op) => {
          const operation = Object.values(op)[0] as { path?: string } | undefined;
          return operation?.path !== undefined ? [operation.path] : [];
        }),
      },
      (stats) => this.executeBulk(options, throwOnError, stats, signal),
    );
  }

  /**
   * One file-store call as a span named `fs.<operation>` with what it
   * addressed and moved, and one duration sample plus per-area byte counts by
   * the component it ran for. The statements it issues are the span's
   * children, so a call's cost is the sum of theirs.
   */
  private async traced<T>(
    operation: string,
    call: { operations: number; paths: readonly string[] },
    run: (stats: FileStoreCallStats) => Promise<T>,
  ): Promise<T> {
    const stats = new FileStoreCallStats(this.areas);
    const distinctPaths = new Set(call.paths);
    const areas = [
      ...new Set([...distinctPaths].map((path) => areaForPath(this.areas, path)?.id ?? '')),
    ].sort();
    const startedAt = performance.now();
    let errorType: string | undefined;
    const component = activeComponent();
    const componentAttributes: Attributes =
      component !== undefined ? { [ATTR_NOEMATA_COMPONENT]: component } : {};
    return withActiveSpan(
      `fs.${operation}`,
      {
        scope: METER_SCOPE_DB,
        attributes: {
          [ATTR_NOEMATA_FS_OPERATION]: operation,
          [ATTR_NOEMATA_FS_OPERATIONS]: call.operations,
          [ATTR_NOEMATA_FS_PATHS]: distinctPaths.size,
          [ATTR_NOEMATA_FS_AREAS]: areas.join(','),
        },
      },
      async (span) => {
        try {
          return await run(stats);
        } catch (error) {
          errorType = errorTypeOf(error);
          throw error;
        } finally {
          span.setAttributes({
            [ATTR_NOEMATA_FS_FILES_READ]: stats.filesRead,
            [ATTR_NOEMATA_FS_FILES_WRITTEN]: stats.filesWritten,
            [ATTR_NOEMATA_FS_BYTES_READ]: sum(stats.readByArea.values()),
            [ATTR_NOEMATA_FS_BYTES_WRITTEN]: sum(stats.writtenByArea.values()),
          });
          fsOperationDuration.record((performance.now() - startedAt) / 1000, {
            [ATTR_NOEMATA_FS_OPERATION]: operation,
            ...componentAttributes,
            ...(errorType ? { [ATTR_ERROR_TYPE]: errorType } : {}),
          });
          for (const [area, bytes] of stats.readByArea) {
            fsBytes.add(bytes, {
              [ATTR_NOEMATA_FS_DIRECTION]: 'read',
              [ATTR_NOEMATA_FS_AREA]: area,
              ...componentAttributes,
            });
          }
          for (const [area, bytes] of stats.writtenByArea) {
            fsBytes.add(bytes, {
              [ATTR_NOEMATA_FS_DIRECTION]: 'written',
              [ATTR_NOEMATA_FS_AREA]: area,
              ...componentAttributes,
            });
          }
        }
      },
    );
  }

  private async executeBulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: boolean,
    stats: FileStoreCallStats,
    signal: AbortSignal,
  ): Promise<FileStoreBulkResultOf<T>> {
    const reads: InitialReadSlot[] = [];
    const writes: InitialWriteSlot[] = [];
    const deletes: InitialDeleteSlot[] = [];
    const entries: InitialEntrySlot[] = [];
    const existsOps: InitialExistsSlot[] = [];
    const versions: InitialVersionSlot[] = [];
    const finds: InitialFindSlot[] = [];
    const searches: InitialSearchSlot[] = [];

    options.forEach((op, index) => {
      if ('read' in op) {
        reads.push({ index, op: op.read });
      } else if ('write' in op) {
        writes.push({ index, op: op.write });
      } else if ('delete' in op) {
        deletes.push({ index, op: op.delete });
      } else if ('entry' in op) {
        entries.push({ index, op: op.entry });
      } else if ('exists' in op) {
        existsOps.push({ index, op: op.exists });
      } else if ('version' in op) {
        versions.push({ index, op: op.version });
      } else if ('find' in op) {
        finds.push({ index, op: op.find });
      } else {
        searches.push({ index, op: op.search });
      }
    });

    // Acquire claims before reading versions: a prior creator may commit while we wait.
    const claimed = await this.claimCreateOnlyWrites(
      writes.map((slot) => this.validateWrite(slot)),
      signal,
    );
    try {
      const [versionsByKind, readsResolved, findResults, searchResults] = await Promise.all([
        this.fetchVersions(
          {
            writes: claimed.writes.filter((slot): slot is InitialWriteSlot => !('error' in slot)),
            deletes,
            entries,
            existsOps,
          },
          signal,
        ),
        this.fetchReadVersionsAndBlobs(reads, stats, signal),
        Promise.all(
          finds.map((find) =>
            this.executeFind(find, signal).catch((error) => {
              return {
                index: find.index,
                result: { error },
              };
            }),
          ),
        ),
        Promise.all(
          searches.map((search) =>
            this.executeSearch(search, signal).catch((error) => {
              return {
                index: search.index,
                result: { error },
              };
            }),
          ),
        ),
      ]);

      const { writes: preflightedWrites, deletes: preflightedDeletes } =
        validatePreflightConditions({
          writes: [
            ...versionsByKind.writes,
            ...claimed.writes.filter((slot): slot is ErroredSlot => 'error' in slot),
          ],
          deletes: versionsByKind.deletes,
        });
      const writesAfterBlob = await this.insertWriteBlobs(preflightedWrites, stats, signal);
      const [writeResults, deleteResults, versionResults] = await this.insertVersionRows(
        writesAfterBlob,
        preflightedDeletes,
        versions,
        signal,
      );

      const resolved: ResolvedSlot[] = [
        ...readsResolved.map((s) => this.finalizeRead(s)),
        ...versionsByKind.entries.map((s) => this.finalizeEntry(s)),
        ...versionsByKind.existsOps.map((s) => this.finalizeExists(s)),
        ...findResults,
        ...searchResults,
        ...writeResults,
        ...deleteResults,
        ...versionResults,
      ];

      resolved.sort((a, b) => a.index - b.index);

      if (throwOnError) {
        throwBulkErrors(resolved.map((slot) => slot.result));
      }

      return resolved.map((r) => r.result) as FileStoreBulkResultOf<T>;
    } finally {
      // Failed reads must release claims too, so an immediate retry can proceed.
      await this.releaseCreateOnlyClaims(claimed.keys, signal);
    }
  }

  /**
   * Serialize `ifAbsent` writes through the coordinator: exactly one of any
   * concurrent set of creators for a path proceeds to preflight; the rest fail
   * with the winner's hash. The claim only guards the race window — the
   * version row the winner inserts is the durable truth that preflights (and
   * post-TTL attempts) observe. The short TTL bounds the false-conflict window
   * after a create whose insert failed. With `coordination: null` the
   * preflight alone decides, inheriting the documented best-effort stance.
   */
  private async claimCreateOnlyWrites(
    writes: Array<InitialWriteSlot | ErroredSlot>,
    signal: AbortSignal,
  ): Promise<{
    writes: Array<InitialWriteSlot | ErroredSlot>;
    /** The claims this call won, to hand back once preflight and insertion settle. */
    keys: Array<{ key: string; value: string }>;
  }> {
    const coordination = this.coordination;
    if (!coordination) {
      return { writes, keys: [] };
    }
    // Every create-only write's key goes out in one call: a distributed
    // backend charges per statement, so claiming them one at a time would
    // scale the batch's cost with its width — the one thing batching the
    // writes was meant to avoid. A path repeated within the call is judged
    // here first: the coordinator answers once per key, so the first slot
    // takes that answer and every later slot loses to it, exactly as a
    // second claim would have.
    const lost = new Map<number, Error>();
    const requests = new Map<string, InitialWriteSlot>();
    for (const slot of writes) {
      if ('error' in slot || !('ifAbsent' in slot.op.condition)) {
        continue;
      }
      const key = this.createClaimKey(slot.op.namespace, slot.op.path);
      const first = requests.get(key);
      if (first) {
        lost.set(slot.index, new StaleContentError(slot.op.path, null, first.op.hash));
        continue;
      }
      requests.set(key, slot);
    }
    if (requests.size === 0) {
      return { writes, keys: [] };
    }
    const outcomes = await coordination.claimMany(
      [...requests].map(([key, slot]) => ({ key, value: slot.op.hash })),
      { ttlMs: CREATE_CLAIM_TTL_MS, signal },
    );
    const keys: Array<{ key: string; value: string }> = [];
    for (const [key, slot] of requests) {
      const outcome = outcomes.get(key);
      if (outcome && 'lost' in outcome) {
        lost.set(slot.index, new StaleContentError(slot.op.path, null, outcome.lost.current));
        continue;
      }
      keys.push({ key, value: slot.op.hash });
    }
    const claimed = writes.map((slot) => {
      const error = 'error' in slot ? null : lost.get(slot.index);
      return error ? { index: slot.index, error } : slot;
    });
    return { writes: claimed, keys };
  }

  private async releaseCreateOnlyClaims(
    keys: ReadonlyArray<{ key: string; value: string }>,
    signal: AbortSignal,
  ): Promise<void> {
    const coordination = this.coordination;
    if (!coordination || keys.length === 0) {
      return;
    }
    // Best effort: a claim that stays behind expires with its TTL.
    await coordination.unclaimMany(keys, signal).catch(() => {});
  }

  /** The coordination key serializing create-only writes to one path. */
  private createClaimKey(namespace: string, path: string): string {
    return `file:${this.database}.${this.versionsTable}:${namespace}\u0000${path}`;
  }

  /** Fetches deduplicated version rows for write/delete conditions, entries and existence checks. */
  private async fetchVersions(
    args: {
      writes: InitialWriteSlot[];
      deletes: InitialDeleteSlot[];
      entries: InitialEntrySlot[];
      existsOps: InitialExistsSlot[];
    },
    signal: AbortSignal,
  ): Promise<{
    writes: WriteSlotWithVersion[];
    deletes: DeleteSlotWithVersion[];
    entries: EntrySlotWithVersion[];
    existsOps: ExistsSlotWithVersion[];
  }> {
    const writeReqs: Array<[InitialWriteSlot, ClickHouseFileStoreVersionRequest | null]> =
      args.writes.map((slot) => [
        slot,
        'always' in slot.op.condition
          ? null
          : { path: slot.op.path, namespace: slot.op.namespace, version: slot.op.version },
      ]);
    const deleteReqs: Array<[InitialDeleteSlot, ClickHouseFileStoreVersionRequest | null]> =
      args.deletes.map((slot) => [
        slot,
        'always' in slot.op.condition
          ? null
          : { path: slot.op.path, namespace: slot.op.namespace, version: slot.op.version },
      ]);
    const entryReqs: Array<[InitialEntrySlot, ClickHouseFileStoreVersionRequest]> =
      args.entries.map((slot) => [
        slot,
        { path: slot.op.path, namespace: slot.op.namespace, version: slot.op.version },
      ]);
    const existsReqs: Array<[InitialExistsSlot, ClickHouseFileStoreVersionRequest]> =
      args.existsOps.map((slot) => [
        slot,
        { path: slot.op.path, namespace: slot.op.namespace, version: slot.op.version },
      ]);

    const requests = [
      ...writeReqs.map(([, r]) => r),
      ...deleteReqs.map(([, r]) => r),
      ...entryReqs.map(([, r]) => r),
      ...existsReqs.map(([, r]) => r),
    ];

    const versionsByKey = await this.fetchRankedVersions(requests, signal);

    const lookup = (req: ClickHouseFileStoreVersionRequest | null): FileVersionRow | null =>
      req ? (versionsByKey.get(createVersionRequestKey(req)) ?? null) : null;

    return {
      writes: writeReqs.map(([slot, req]) => ({ ...slot, versionRow: lookup(req) })),
      deletes: deleteReqs.map(([slot, req]) => ({ ...slot, versionRow: lookup(req) })),
      entries: entryReqs.map(([slot, req]) => ({ ...slot, versionRow: lookup(req) })),
      existsOps: existsReqs.map(([slot, req]) => ({ ...slot, versionRow: lookup(req) })),
    };
  }

  /**
   * Returns the highest-priority matching version row for each request, keyed
   * by `createVersionRequestKey`. Requests without a match are omitted.
   */
  private async fetchRankedVersions(
    requests: ReadonlyArray<ClickHouseFileStoreVersionRequest | null>,
    signal: AbortSignal,
  ): Promise<Map<string, FileVersionRow>> {
    const queries = createRankedVersionsQueryByVersionRequest({
      requests,
      tableName: this.versionsTable,
      database: this.database,
      areaFilter: (paths) => fileStorePathAreas(this.areas, paths),
    });
    const versionsByKey = new Map<string, FileVersionRow>();
    await mapConcurrent(queries, QUERY_PARAMETER_BATCH_CONCURRENCY, async ({ query, ordered }) => {
      const rows = await this.withTable(() =>
        this.client
          .query({
            query: query.sql,
            format: 'JSONEachRow',
            query_params: query.parameters,
            abort_signal: signal,
          })
          .then((rs) => rs.json<RankedVersionsByVersionRequestRow>()),
      );
      for (const row of rows) {
        versionsByKey.set(ordered[row.req_idx]!, {
          path: row.path,
          namespace: row.namespace,
          version: row.version,
          hash: row.hash,
          created_at: row.created_at,
          deletion: row.deletion,
        });
      }
    });
    return versionsByKey;
  }

  /**
   * Resolve versions once, then read their immutable blobs using the leading hash key.
   */
  private async fetchReadVersionsAndBlobs(
    reads: InitialReadSlot[],
    stats: FileStoreCallStats,
    signal: AbortSignal,
  ): Promise<ReadSlotWithVersionAndBlob[]> {
    if (reads.length === 0) {
      return [];
    }

    const requests: ClickHouseFileStoreVersionRequest[] = reads.map((slot) => ({
      path: slot.op.path,
      namespace: slot.op.namespace,
      version: slot.op.version,
    }));

    const versions = await this.fetchRankedVersions(requests, signal);
    const blobs = await this.fetchBlobs(
      [...versions.values()].filter((row) => row.hash !== ''),
      null,
      signal,
      stats,
    );

    interface Resolved {
      versionRow: FileVersionRow;
      blob: ReadBlob | null;
    }

    const byKey = new Map<string, Resolved>();
    for (const [key, versionRow] of versions) {
      const blob = blobs.get(JSON.stringify([versionRow.path, versionRow.hash])) ?? null;
      byKey.set(key, { versionRow, blob });
    }

    return reads.map((slot, i) => {
      const data = byKey.get(createVersionRequestKey(requests[i]));
      return {
        ...slot,
        versionRow: data?.versionRow ?? null,
        blob: data?.blob ?? null,
      };
    });
  }

  /**
   * Execute find.
   *
   * TODO: deduplicate the SQL shape with `runFetchVersionsQuery` /
   * `fetchReadVersionsAndBlobs` — all three resolve "highest-priority version
   * row by namespace ranking" but share no SQL today.
   */
  private async executeFind(
    slot: InitialFindSlot,
    signal: AbortSignal,
  ): Promise<ResolvedSlotSuccess> {
    const { op } = slot;

    interface Row {
      path: string;
      namespace: FileStoreNamespace;
      version: FileStoreVersion;
      hash: string;
      deletion: FileStoreDeletion;
    }

    // Glob filtering is pushed down: `compilePathFilterSql` translates the
    // supported pattern subset into an exact predicate over `path`, so the scan
    // returns exactly the matching rows — no in-memory post-filter.
    const ranked = createRankedVersionsQueryByPath({
      tableName: this.versionsTable,
      database: this.database,
      maxDeletion: op.deletions,
      namespace: op.namespace,
      version: op.version,
      pathFilter: compilePathFilterSql({ patterns: op.patterns, exclude: op.exclude }),
      areaFilter: fileStoreNamespaceAreas(op.namespace) ?? fileStoreExcludedAreas(this.areas, op),
    });

    const rows = await this.withTable(() =>
      this.client
        .query({
          query: ranked.sql,
          format: 'JSONEachRow',
          query_params: ranked.parameters,
          abort_signal: signal,
        })
        .then((rs) => rs.json<Row>()),
    );

    const items = rows.map((r) =>
      r.deletion === NOT_DELETED
        ? {
            entry: {
              path: r.path,
              hash: r.hash,
              namespace: r.namespace,
              version: r.version,
            },
          }
        : {
            entry: {
              path: r.path,
              hash: r.hash,
              namespace: r.namespace,
              deleted: true as const,
            },
          },
    );

    return { index: slot.index, result: { success: { find: { items } } } };
  }

  /**
   * Search is plaintext-only: `text_contents` is populated only when
   * `key_id === ''`, so encrypted blobs are invisible to search by design.
   * Substring matching uses `position(...)` which scans text — the `tokenbf_v1`
   * index on `text_contents` only accelerates token-equality predicates, not
   * arbitrary substrings; matching the existing dialect's behavior.
   */

  private async executeSearch(
    slot: InitialSearchSlot,
    signal: AbortSignal,
  ): Promise<ResolvedSlotSuccess> {
    const { op } = slot;

    interface Row {
      path: string;
      namespace: FileStoreNamespace;
      version: FileStoreVersion;
      hash: string;
    }

    const ranked = createRankedVersionsQueryByPath({
      namespace: op.namespace,
      version: op.version,
      maxDeletion: NOT_DELETED,
      tableName: this.versionsTable,
      database: this.database,
      pathFilter: null,
      areaFilter: fileStoreNamespaceAreas(op.namespace),
    });

    // TODO: add vector search + validate CH's full-text search capabilities
    const rows = await this.withTable(() =>
      this.client
        .query({
          query: `
              -- Phase 1d: ranked-versions derived table JOINed to plaintext
              -- blobs whose text_contents contains the search term.
              SELECT vr.path AS path, vr.namespace AS namespace,
                     vr.version AS version, vr.hash AS hash
              FROM (${ranked.sql}) vr
              INNER JOIN (
                SELECT hash, path FROM {database:Identifier}.{blobs_table_name:Identifier}
                WHERE text_contents != ''
                  AND position(text_contents, {match:String}) > 0
              ) fb ON fb.hash = vr.hash AND fb.path = vr.path
            `,
          format: 'JSONEachRow',
          abort_signal: signal,
          query_params: {
            ...ranked.parameters,
            database: this.database,
            blobs_table_name: this.blobsTable,
            match: op.match,
          },
        })
        .then((rs) => rs.json<Row>()),
    );

    const items = rows.map((r) => ({
      entry: { path: r.path, hash: r.hash, namespace: r.namespace, version: r.version },
    }));

    return { index: slot.index, result: { success: { search: { items } } } };
  }

  /**
   * The error for an op that would store `path` in `namespace` when `path`
   * belongs to a declared area and `namespace` is not `shared`, or `null`.
   */
  private areaNamespaceError(path: string, namespace: FileStoreNamespace): Error | null {
    const area = areaForPath(this.areas, path);
    return area && namespace !== SHARED_NAMESPACE
      ? new AreaOutsideSharedNamespaceError(path, area.id, namespace)
      : null;
  }

  /** A write whose contents contradict its path, or whose area refuses its namespace, fails its own slot. */
  private validateWrite(slot: InitialWriteSlot): InitialWriteSlot | ErroredSlot {
    const error = this.areaNamespaceError(slot.op.path, slot.op.namespace);
    return error ? { index: slot.index, error } : validateContentsKind(slot);
  }

  /**
   * Phase 3. Single batch INSERT of blob rows for every write that survived
   * preflight. Errored writes pass through unchanged. On insert failure all
   * involved writes become `ErroredSlot` (the failure is shared — there is
   * no per-row error reporting from a batch insert).
   */
  private async insertWriteBlobs(
    writes: Array<PreflightedWriteSlot | ErroredSlot>,
    stats: FileStoreCallStats,
    signal: AbortSignal,
  ): Promise<Array<PreflightedWriteSlot | ErroredSlot>> {
    const ok = writes.filter(isPreflighted);
    if (ok.length === 0) {
      return writes;
    }

    const rows = ok.map((slot) => {
      const keyID = this.resolveKeyID(slot.op.path);
      const contents = slot.op.contents;
      const { stored, plaintextBytes } = this.encodeContents(keyID, contents);
      stats.written(slot.op.path, plaintextBytes);
      // text_contents is only useful for plaintext full-text search; encrypted
      // or binary contents would defeat the index, and an area declared
      // `indexed: false` opts its machine-written data out — all write ''
      // (the column DEFAULT).
      const indexed = keyID === '' && (areaForPath(this.areas, slot.op.path)?.indexed ?? true);
      return {
        path: slot.op.path,
        namespace: slot.op.namespace,
        hash: slot.op.hash,
        key_id: keyID,
        contents: stored,
        text_contents: indexed && 'string' in contents ? contents.string : '',
      };
    });

    try {
      await this.withTable(() =>
        this.client.insert({
          table: `${this.database}.${this.blobsTable}`,
          format: 'JSONEachRow',
          values: rows,
          abort_signal: signal,
        }),
      );
      return writes;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      return writes.map((slot) => ('error' in slot ? slot : { index: slot.index, error }));
    }
  }

  /**
   * Phase 4. Single batch INSERT of version rows across all three write-side
   * kinds: writes (success path), deletes (tombstones with `deletion = SOFT |
   * HARD`), and version ops (publish an existing hash at a new version). Mixed
   * row shapes go in one INSERT — JSONEachRow tolerates per-row column
   * variation since omitted columns fall back to schema DEFAULTs.
   *
   * On insert failure all participating ops error with the shared error;
   * already-errored slots from preflight retain their original error.
   *
   * `FileStoreDeleteResult.deleted` is always `true` on success — the store
   * does not report whether the path actually had a row to remove.
   */
  private async insertVersionRows(
    writes: Array<PreflightedWriteSlot | ErroredSlot>,
    deletes: Array<PreflightedDeleteSlot | ErroredSlot>,
    versions: InitialVersionSlot[],
    signal: AbortSignal,
  ): Promise<[ResolvedSlot[], ResolvedSlot[], ResolvedSlot[]]> {
    const okWrites = writes.filter(isPreflighted);
    const checkedDeletes = deletes.map((slot): PreflightedDeleteSlot | ErroredSlot => {
      const error = isPreflighted(slot)
        ? this.areaNamespaceError(slot.op.path, slot.op.namespace)
        : null;
      return error ? { index: slot.index, error } : slot;
    });
    const okDeletes = checkedDeletes.filter(isPreflighted);
    const versionErrors = new Map<number, Error>();
    for (const slot of versions) {
      const area = areaForPath(this.areas, slot.op.path);
      if (area && 'expire_after' in area.retention) {
        versionErrors.set(slot.index, new VersionInExpiringAreaError(slot.op.path, area.id));
      } else {
        const error = this.areaNamespaceError(slot.op.path, slot.op.namespace);
        if (error) {
          versionErrors.set(slot.index, error);
        }
      }
    }
    const okVersions = versions.filter((slot) => !versionErrors.has(slot.index));

    const rows: Array<Omit<FileVersionRow, 'created_at'>> = [
      ...okWrites.map((slot) => ({
        path: slot.op.path,
        namespace: slot.op.namespace,
        hash: slot.op.hash,
        version: slot.op.version,
        deletion: NOT_DELETED,
      })),
      ...okDeletes.map((slot) => ({
        path: slot.op.path,
        namespace: slot.op.namespace,
        // Tombstone — no blob is referenced.
        hash: '',
        version: slot.op.version,
        deletion: slot.op.deletion,
        // Hard deletes set _deleted=1 so ReplacingMergeTree FINAL collapses the
        // row out entirely on the next merge. Soft deletes stay visible with
        // deletion=1 so finalize/read can surface "not found" while keeping the
        // history queryable.
        _deleted: slot.op.deletion === HARD_DELETED ? 1 : 0,
      })),
      ...okVersions.map((slot) => ({
        path: slot.op.path,
        namespace: slot.op.namespace,
        hash: slot.op.hash,
        version: slot.op.version,
        deletion: NOT_DELETED,
      })),
    ];

    let insertError: Error | null = null;
    if (rows.length > 0) {
      try {
        await this.withTable(() =>
          this.client.insert({
            table: `${this.database}.${this.versionsTable}`,
            format: 'JSONEachRow',
            values: rows,
            abort_signal: signal,
          }),
        );
      } catch (err) {
        insertError = err instanceof Error ? err : new Error(String(err));
      }
    }

    const writeResults: ResolvedSlot[] = writes.map((slot) => {
      if ('error' in slot) {
        return { index: slot.index, result: { error: slot.error } };
      }
      if (insertError) {
        return { index: slot.index, result: { error: insertError } };
      }
      return {
        index: slot.index,
        result: {
          success: {
            write: {
              path: slot.op.path,
              namespace: slot.op.namespace,
              version: slot.op.version,
              hash: slot.op.hash,
            },
          },
        },
      };
    });

    const deleteResults: ResolvedSlot[] = checkedDeletes.map((slot) => {
      if ('error' in slot) {
        return { index: slot.index, result: { error: slot.error } };
      }
      if (insertError) {
        return { index: slot.index, result: { error: insertError } };
      }
      return {
        index: slot.index,
        result: {
          success: { delete: { path: slot.op.path, deleted: true } },
        },
      };
    });

    const versionResults: ResolvedSlot[] = versions.map((slot) => {
      const refused = versionErrors.get(slot.index);
      if (refused) {
        return { index: slot.index, result: { error: refused } };
      }
      if (insertError) {
        return { index: slot.index, result: { error: insertError } };
      }
      return {
        index: slot.index,
        result: {
          success: {
            version: {
              path: slot.op.path,
              namespace: slot.op.namespace,
              version: slot.op.version,
              hash: slot.op.hash,
            },
          },
        },
      };
    });

    return [writeResults, deleteResults, versionResults];
  }

  private finalizeRead(slot: ReadSlotWithVersionAndBlob): ResolvedSlot {
    if (!slot.versionRow || slot.versionRow.deletion !== NOT_DELETED || !slot.blob) {
      return {
        index: slot.index,
        result: { error: new FileNotFoundError(`File not found: ${slot.op.path}`) },
      };
    }
    const contents = this.decodeContents(
      slot.blob.key_id,
      slot.versionRow.path,
      slot.blob.contents,
    );
    return {
      index: slot.index,
      result: {
        success: {
          read: {
            path: slot.versionRow.path,
            namespace: slot.versionRow.namespace,
            version: slot.versionRow.version,
            hash: slot.versionRow.hash,
            contents,
          },
        },
      },
    };
  }

  private finalizeEntry(slot: EntrySlotWithVersion): ResolvedSlot {
    if (!slot.versionRow || slot.versionRow.deletion !== NOT_DELETED) {
      return {
        index: slot.index,
        result: { error: new FileNotFoundError(`File not found: ${slot.op.path}`) },
      };
    }
    return {
      index: slot.index,
      result: {
        success: {
          entry: {
            path: slot.versionRow.path,
            hash: slot.versionRow.hash,
            namespace: slot.versionRow.namespace,
            version: slot.versionRow.version,
          },
        },
      },
    };
  }

  private finalizeExists(slot: ExistsSlotWithVersion): ResolvedSlot {
    const live = !!slot.versionRow && slot.versionRow.deletion === NOT_DELETED;
    return {
      index: slot.index,
      result: {
        success: {
          exists: {
            path: slot.op.path,
            exists: live,
          },
        },
      },
    };
  }

  async read(options: FileStoreReadOptions, signal: AbortSignal): Promise<FileStoreReadResult> {
    const [result] = await this.bulk([{ read: options }], true, signal);
    return result.success.read;
  }

  async write(options: FileStoreWriteOptions, signal: AbortSignal): Promise<FileStoreWriteResult> {
    const [result] = await this.bulk([{ write: options }], true, signal);
    return result.success.write;
  }

  async delete(
    options: FileStoreDeleteOptions,
    signal: AbortSignal,
  ): Promise<FileStoreDeleteResult> {
    const [result] = await this.bulk([{ delete: options }], true, signal);
    return result.success.delete;
  }

  async entry(options: FileStoreEntryOptions, signal: AbortSignal): Promise<FileStoreEntryResult> {
    const [result] = await this.bulk([{ entry: options }], true, signal);
    return result.success.entry;
  }

  async exists(
    options: FileStoreExistsOptions,
    signal: AbortSignal,
  ): Promise<FileStoreExistsResult> {
    const [result] = await this.bulk([{ exists: options }], true, signal);
    return result.success.exists;
  }

  async version(
    options: FileStoreVersionOptions,
    signal: AbortSignal,
  ): Promise<FileStoreVersionResult> {
    const [result] = await this.bulk([{ version: options }], true, signal);
    return result.success.version;
  }

  find(
    options: FileStoreFindOptions & { deletions: FileStoreDeletionSoft },
    signal: AbortSignal,
  ): Promise<FileStoreFindResultWithSoftDeletions>;
  find(options: FileStoreFindOptions, signal: AbortSignal): Promise<FileStoreFindResult>;
  async find(options: FileStoreFindOptions, signal: AbortSignal): Promise<FileStoreFindResult> {
    const [result] = await this.bulk([{ find: options }], true, signal);
    return result.success.find;
  }

  async search(
    options: FileStoreSearchOptions,
    signal: AbortSignal,
  ): Promise<FileStoreSearchResult> {
    const [result] = await this.bulk([{ search: options }], true, signal);
    return result.success.search;
  }
}

/** A write whose contents variant contradicts its path fails its own slot, like a failed condition. */
function validateContentsKind(slot: InitialWriteSlot): InitialWriteSlot | ErroredSlot {
  try {
    assertContentsKind(slot.op.path, slot.op.contents);
    return slot;
  } catch (error) {
    return { index: slot.index, error: error instanceof Error ? error : new Error(String(error)) };
  }
}
