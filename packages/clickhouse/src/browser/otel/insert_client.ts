import type { ClickHouseClient, DataFormat } from '@clickhouse/client-web';
import type { InsertClient } from '../../shared/otel/client.ts';

/**
 * Why both casts: the web client's typed `insert` constrains `values`
 * to `ReadonlyArray<T> | InputJSON<T> | InputJSONObjectEachRow<T>` and
 * `format` to a JSON/CSV-flavoured `DataFormat` union. The *runtime*
 * just POSTs `params.values` straight to fetch (see
 * `web_connection.js`'s `insert`: `body: params.values`) and appends
 * `FORMAT <name>` to the query — so a `ReadableStream<Uint8Array>` and
 * `RowBinaryWithNamesAndTypes` work end to end. The casts are contained
 * here so user code stays clean.
 *
 * `exec` is not viable on the web client: its runtime explicitly
 * sets `body: params.query`, ignoring `values` entirely.
 */
function castValues(stream: ReadableStream<Uint8Array>): readonly unknown[] {
  return stream as unknown as readonly unknown[];
}

function castFormat(format: string): DataFormat {
  return format as DataFormat;
}

/**
 * Wrap a `@clickhouse/client-web` instance so it satisfies mimesis's
 * `InsertClient` while keeping the wire format identical to the server
 * adapter (`RowBinaryWithNamesAndTypes`). The same byte-snapshot tests
 * lock the payload across environments.
 */
export function clickhouseWebInsertClient(client: ClickHouseClient): InsertClient {
  return {
    async insert({ table, format, data, settings }) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(data);
          controller.close();
        },
      });
      await client.insert({
        table,
        format: castFormat(format),
        values: castValues(stream),
        ...(settings === undefined ? {} : { clickhouse_settings: settings }),
      });
    },
  };
}
