import pick from 'lodash-es/pick.js';
import type {
  UniqueKeyStorageTable,
  UniqueKeyStorageTableClient,
  UniqueKeyStorageTableDeleteMethod,
  UniqueKeyStorageTableGetMethod,
  UniqueKeyStorageTableHasMethod,
  UniqueKeyStorageTableInsertMethod,
  UniqueKeyStorageTableInsertManyMethod,
  UniqueKeyStorageTableListMethod,
} from '@noemata/client/storage/unique_key_table.ts';
import type {
  StorageTableColumn,
  StorageTableDocumentOf,
  StorageTableRetention,
} from '@noemata/client/storage/table_base.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { DBStorageTableError } from '@noemata/client/storage/errors.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { hash } from '@noemata/std/server/hash.ts';
import type { ClickHouseClientLike } from '../../../shared/db/clickhouse_client_like.ts';
import { toSafeIdentifier } from '../../../shared/to_safe_identifier.ts';
import {
  isDatabaseNotFoundError,
  isTableNotFoundError,
} from '../../../shared/clickhouse_errors.ts';
import type { ClickHouseStorageTableClientBaseOptions } from './base.ts';
import { ClickHouseStorageTableClientBase } from './base.ts';

/** ClickHouse column type for each storage-layer primitive type. */
const PRIMITIVE_TYPE_MAP: Record<string, string> = {
  keyword: 'String',
  text: 'String',
  datetime: 'DateTime64(6)',
  boolean: 'UInt8',
};

function toClickHouseColumnType(col: StorageTableColumn): string {
  let baseType: string;
  if (typeof col.type === 'object' && 'array' in col.type) {
    const elementType = PRIMITIVE_TYPE_MAP[col.type.array] ?? 'String';
    baseType = `Array(${elementType})`;
  } else {
    baseType = PRIMITIVE_TYPE_MAP[col.type] ?? 'String';
  }
  return col.nullable ? `Nullable(${baseType})` : baseType;
}

/**
 * Renders the retention policy as a `TTL` clause, or returns `null` for `forever`.
 * Uses `_written_at`, which also supplies `_version`; an earlier TTL anchor can
 * expire a replaced row first and resurrect its deleted predecessor.
 */
function toTTLClause(retention: StorageTableRetention): string | null {
  const policy = fromExternalVariant(retention);
  if (policy.type === 'forever') {
    return null;
  }
  const { days } = policy.value;
  // Interpolated into SQL, so hold it to the same strict policy as identifiers.
  if (!Number.isInteger(days) || days <= 0) {
    throw new Error(`Retention must be a positive whole number of days, got: ${days}`);
  }
  return `TTL _written_at + INTERVAL ${days} DAY`;
}

export interface ClickHouseUniqueKeyStorageTableClientOptions extends ClickHouseStorageTableClientBaseOptions {}

export class ClickHouseUniqueKeyStorageTableClient<TTable extends UniqueKeyStorageTable>
  extends ClickHouseStorageTableClientBase<TTable>
  implements UniqueKeyStorageTableClient<TTable>
{
  private readonly client: ClickHouseClientLike;
  private readonly table: TTable;
  private readonly database: string;

  constructor({
    table,
    database,
    client,
    options,
  }: {
    client: ClickHouseClientLike;
    table: TTable;
    /** Database containing the table. */
    database: string;
    options?: ClickHouseUniqueKeyStorageTableClientOptions;
  }) {
    super(options);
    this.client = client;
    this.table = table;
    this.database = toSafeIdentifier(database, 'database');
  }

  private get tableName(): string {
    return `${this.database}.${toSafeIdentifier(this.table.name, 'table')}`;
  }

  /** All declared column names in the table definition. */
  private get columnNames(): string[] {
    return Object.keys(this.table.columns);
  }

  /** Column names as a comma-separated, backtick-escaped SQL SELECT list. */
  private get columnSelectList(): string {
    return this.columnNames.map((n) => `\`${n}\``).join(', ');
  }

  private toDocumentId(values: Record<string, unknown>): string {
    // Hash only declared key columns to keep id derivation deterministic.
    return hash(pick(values, this.table.keys));
  }

  /**
   * Serialize a document's values for ClickHouse insertion.
   * Converts booleans to UInt8 (1/0) and boolean arrays to UInt8 arrays.
   * Prepends system columns (`_id`, `_deleted`).
   */
  private serializeRow(
    document: Record<string, unknown>,
    options?: { _id?: string; _deleted?: number },
  ): Record<string, unknown> {
    const id = options?._id ?? this.toDocumentId(document);
    const deleted = options?._deleted ?? 0;

    const row: Record<string, unknown> = { _id: id, _deleted: deleted };
    for (const col of this.columnNames) {
      const colDef = this.table.columns[col];
      const value = document[col];
      const primitiveType = typeof colDef.type === 'object' ? colDef.type.array : colDef.type;
      if (primitiveType === 'boolean') {
        if (Array.isArray(value)) {
          row[col] = value.map((v: unknown) => (v ? 1 : 0));
        } else {
          row[col] = value ? 1 : 0;
        }
      } else {
        row[col] = value;
      }
    }
    return row;
  }

  /**
   * Deserialize a ClickHouse row back to a document.
   * Converts UInt8 (1/0) back to booleans.
   */
  private deserializeRow(row: Record<string, unknown>): StorageTableDocumentOf<TTable> {
    const doc: Record<string, unknown> = {};
    for (const col of this.columnNames) {
      const colDef = this.table.columns[col];
      const value = row[col];
      const primitiveType = typeof colDef.type === 'object' ? colDef.type.array : colDef.type;
      if (primitiveType === 'boolean') {
        if (Array.isArray(value)) {
          doc[col] = value.map((v: unknown) => v === 1);
        } else {
          doc[col] = value === 1;
        }
      } else {
        doc[col] = value;
      }
    }
    return doc as StorageTableDocumentOf<TTable>;
  }

  /** Creates the database and table when absent. Leaves an existing table unchanged. */
  async ensureSchema(signal: AbortSignal): Promise<void> {
    const existing = await this.client
      .query({
        query:
          'SELECT count() AS c FROM system.tables WHERE database = {database:String} AND name = {table:String}',
        format: 'JSONEachRow',
        query_params: { database: this.database, table: this.table.name },
        abort_signal: signal,
      })
      .then((result) => result.json<{ c: string | number }>());
    if (Number(existing[0]?.c ?? 0) > 0) {
      return;
    }
    await this.client.command({
      query: `CREATE DATABASE IF NOT EXISTS ${this.database}`,
      abort_signal: signal,
    });
    const columnDefs = this.columnNames.map((name) => {
      const col = this.table.columns[name];
      return `  \`${name}\` ${toClickHouseColumnType(col)}`;
    });
    const ttl = toTTLClause(this.table.retention);

    await this.client.command({
      query: `CREATE TABLE IF NOT EXISTS ${this.tableName}
(
  _id String,
  _version UInt64 DEFAULT toUInt64(toUnixTimestamp64Nano(now64(9))),
  _written_at DateTime64(6) DEFAULT now64(6),
  _deleted UInt8,
${columnDefs.join(',\n')}
)
ENGINE = ReplacingMergeTree(_version)
ORDER BY (_id)${ttl ? `\n${ttl}` : ''}`,
      abort_signal: signal,
    });
  }

  /** Maps a missing table or database to `not_initialized`; the client never creates the table. */
  private async withTable<T>(callback: () => Promise<T>): Promise<T> {
    try {
      return await callback();
    } catch (error) {
      if (isTableNotFoundError(error) || isDatabaseNotFoundError(error)) {
        throw new DBStorageTableError(
          { code: 'not_initialized', table: this.tableName },
          { cause: error },
        );
      }
      throw error;
    }
  }

  private fetchLatest(
    id: string,
  ): Promise<
    | { version: number | string; deleted: boolean; document: StorageTableDocumentOf<TTable> }
    | undefined
  > {
    return this.withTable(async () => {
      const resultSet = await this.client.query({
        query: `SELECT _version AS version,
                       _deleted AS deleted,
                       ${this.columnSelectList}
                FROM ${this.tableName}
                WHERE _id = {id:String}
                ORDER BY _version DESC, _written_at DESC
                LIMIT 1`,
        format: 'JSONEachRow',
        query_params: { id },
      });
      const rows = await resultSet.json<Record<string, unknown>>();
      const row = rows[0];
      if (!row) return undefined;

      return {
        version: row.version as number | string,
        deleted: Number(row.deleted) === 1,
        document: this.deserializeRow(row),
      };
    });
  }

  has: UniqueKeyStorageTableHasMethod<TTable> = async (keys) => {
    const id = this.toDocumentId(keys);
    const latest = await this.fetchLatest(id);
    const found = latest !== undefined && !latest.deleted;
    return { found };
  };

  get: UniqueKeyStorageTableGetMethod<TTable> = async (keys) => {
    const id = this.toDocumentId(keys);
    const latest = await this.fetchLatest(id);

    if (!latest || latest.deleted) {
      throw new DBStorageTableError({
        code: 'document_not_found',
        table: this.tableName,
        id,
        keys: pick(keys, this.table.keys),
      });
    }

    return { document: latest.document };
  };

  delete: UniqueKeyStorageTableDeleteMethod<TTable> = async (keys) => {
    const id = this.toDocumentId(keys);
    const latest = await this.fetchLatest(id);
    if (!latest || latest.deleted) {
      return { deleted: false };
    }

    await this.withTable(async () => {
      await this.client.insert({
        table: this.tableName,
        format: 'JSONEachRow',
        values: [
          this.serializeRow(latest.document as Record<string, unknown>, {
            _id: id,
            _deleted: 1,
          }),
        ],
      });
    });

    return { deleted: true };
  };

  insert: UniqueKeyStorageTableInsertMethod<TTable> = async (document) => {
    return await this.withTable(async () => {
      const doc = document as Record<string, unknown>;
      const id = this.toDocumentId(doc);

      // Check existence before inserting to avoid reading our own row back.
      const latest = await this.fetchLatest(id);
      const upsert = latest !== undefined && !latest.deleted;

      await this.client.insert({
        table: this.tableName,
        format: 'JSONEachRow',
        values: [this.serializeRow(doc, { _id: id })],
      });

      return { upsert };
    });
  };

  insertMany: UniqueKeyStorageTableInsertManyMethod<TTable> = async (documents) => {
    if (documents.length === 0) return;

    await this.withTable(async () => {
      const rows = documents.map((document) => {
        const doc = document as Record<string, unknown>;
        return this.serializeRow(doc);
      });

      await this.client.insert({
        table: this.tableName,
        format: 'JSONEachRow',
        values: rows,
      });
    });
  };

  list: UniqueKeyStorageTableListMethod<TTable> = async (options) => {
    return this.withTable(async () => {
      // `_deleted = 0` carries no parameters, so combining it with the
      // optional caller `where` is a plain conjunction — no fragment/param
      // merge needed.
      const userWhere = options?.where ? toFragmentObject(options.where) : undefined;
      const where = userWhere
        ? { sql: `(_deleted = 0) AND (${userWhere.sql})`, parameters: userWhere.parameters }
        : { sql: '(_deleted = 0)', parameters: undefined };

      const resultSet = await this.client.query({
        query: `SELECT ${this.columnSelectList}
                FROM ${this.tableName} FINAL
                WHERE ${where.sql}`,
        query_params: where.parameters,
        format: 'JSONEachRow',
      });
      const rows = await resultSet.json<Record<string, unknown>>();
      const documents = rows.map((row) => this.deserializeRow(row));
      return { documents };
    });
  };
}
