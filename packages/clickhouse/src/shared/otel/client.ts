export interface InsertInput {
  /** Fully qualified table name: `{database}.{table}`. */
  table: string;
  /** ClickHouse format identifier (e.g. `"RowBinaryWithNamesAndTypes"`). */
  format: string;
  /** Pre-encoded body bytes. */
  data: Uint8Array;
  /**
   * Per-insert ClickHouse query settings. The writer attaches these
   * based on the chosen format (e.g. `input_format_with_types_use_header`
   * for the RowBinary path); adapters MUST forward them to the server
   * — via URL search params for the fetch transport, via
   * `clickhouse_settings` for `@clickhouse/client(-web)`.
   */
  settings?: Readonly<Record<string, string>>;
}

/**
 * Minimum surface the writer needs from a ClickHouse client. Server and
 * browser adapters wrap `@clickhouse/client` / `@clickhouse/client-web`
 * to implement this without leaking either of those types into the
 * shared layer.
 */
export interface InsertClient {
  insert(input: InsertInput): Promise<void>;
}
