import { Readable } from 'node:stream';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import type { InsertClient } from '../../shared/otel/client.ts';

/**
 * Subset of the client surface this adapter depends on. Narrowing to
 * `exec` lets the chDB-backed test shim
 * (`../../shared/testing/chdb_client.ts`) stand in for a real client.
 */
export type InsertableNodeClient = Pick<ClickHouseClientLike, 'exec'>;

/**
 * Wrap a Node `@clickhouse/client` (or any shim implementing
 * {@link InsertableNodeClient}) so it satisfies mimesis's
 * `InsertClient`.
 *
 * Uses `exec` rather than `insert`: `insert()` always runs `values`
 * through the client's values encoder, which passes bytes through only
 * for its `SupportedRawFormats` list (CSV/TSV/CustomSeparated/Parquet).
 * RowBinary is not on that list, so `insert()` rejects a byte stream
 * outright and JSON-encodes an object-mode one. `exec` with `values` is
 * the documented escape hatch for a custom FORMAT clause: the query
 * travels in the search params and the stream is POSTed as the raw body,
 * untouched.
 */
export function clickhouseClientInsertClient(client: InsertableNodeClient): InsertClient {
  return {
    async insert({ table, format, data, settings }) {
      // `objectMode: false` keeps this a byte stream — `Readable.from`
      // defaults to object mode, which makes the client treat each chunk
      // as a row to serialize. Wrapping in an array emits one Buffer
      // chunk rather than streaming the Buffer byte by byte.
      const values = Readable.from([Buffer.from(data.buffer, data.byteOffset, data.byteLength)], {
        objectMode: false,
      });
      const { stream } = await client.exec({
        query: `INSERT INTO ${table} FORMAT ${format}`,
        values,
        ...(settings === undefined ? {} : { clickhouse_settings: settings }),
      });
      // `exec` holds the socket until its response stream is consumed;
      // an INSERT's response body carries nothing we need.
      (stream as Readable).destroy();
    },
  };
}
