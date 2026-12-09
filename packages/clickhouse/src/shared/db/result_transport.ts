/**
 * HTTP and ArrowStream settings for ClickHouse results.
 *
 * ArrowStream requests use unframed data so readers can access values lazily.
 * Requests set result compression from `db.clickhouse.compression`; uncompressed
 * results can be several times larger.
 */

/**
 * Settings every ArrowStream request carries.
 *
 * ClickHouse defaults `output_format_arrow_compression_method` to `lz4_frame`,
 * which costs on both axes at once. LZ4 removes the columnar redundancy that
 * HTTP compression exploits far better — measured across 19 result shapes, it
 * shipped more bytes than uncompressed in 107 of 114 (shape × encoding) cells,
 * by up to 1.94x. It also has to be inflated before a single value can be read,
 * which forfeits the laziness the format is for: `tableFromIPC` costs ~10 µs
 * regardless of payload size until LZ4 makes it materialize every buffer.
 *
 * This setting relies on HTTP compression. With `db.clickhouse.compression:
 * false`, results travel uncompressed from ClickHouse and can be several times
 * larger. Use that setting only when ClickHouse runs next to Noemata. Deployments
 * with `api.server.compression: false` must confirm that their edge compresses
 * {@link ARROW_STREAM_CONTENT_TYPE} (see `ServerConfig.compression`).
 */
export const ARROW_STREAM_SETTINGS = {
  output_format_arrow_compression_method: 'none',
} as const;

/**
 * Settings every ArrowStream request carries unless the request sets them.
 *
 * `LowCardinality` columns, including array elements and map keys, arrive as
 * Arrow dictionaries: each distinct string crosses the wire and decodes once per
 * record batch instead of once per row. Every reader of a result, and the upload
 * of an inline table as a ClickHouse external table, accepts dictionary columns.
 * A function result over a `LowCardinality` column keeps the type, so
 * `StatusCode = 'Error'` arrives as `Dictionary(UInt8)`: code that classifies a
 * column by its Arrow type reads the dictionary's value type
 * (`dictionaryValueType`).
 */
export const ARROW_STREAM_DEFAULTS = {
  output_format_arrow_low_cardinality_as_dictionary: 1,
} as const;

/**
 * Content-Type ClickHouse uses for ArrowStream results. The server's
 * `@fastify/compress` plugin compresses this type, and the proxy forwards it
 * unchanged. If ClickHouse labelled results with another type, such as
 * `application/vnd.apache.arrow.stream`, the plugin would stop compressing
 * them for the browser without any error. `result_transport.integration.test.ts`
 * checks the ClickHouse response type; `register_compression.test.ts` checks
 * server compression. Changing this constant after a ClickHouse upgrade also
 * requires checking that the plugin compresses the new type.
 */
export const ARROW_STREAM_CONTENT_TYPE = 'application/octet-stream';

/**
 * The coding a request asks ClickHouse to compress a result with when
 * `db.clickhouse.compression` is on. gzip is the only coding
 * `@clickhouse/client` decodes, so the `fetch` requests (external-table queries
 * and the browser proxy) ask for the same coding as the driver.
 *
 * TODO(compression passthrough): on the proxy this codes only the
 * ClickHouse→server hop, which for the managed binary is loopback. To get
 * `zstd` where it pays — the browser↔server hop, possibly over the internet —
 * the proxy would forward the client's `accept-encoding` to ClickHouse, keep
 * `content-encoding`, and stream the coded body straight through for the
 * browser to decode, rather than decoding server-side. That is a larger change:
 * `passthrough` must stop stripping `content-encoding`, the proxy can no longer
 * inspect or reshape the body, and it needs a fallback for clients that
 * advertise no coding ClickHouse can emit.
 */
export const RESULT_ACCEPT_ENCODING = 'gzip';

/**
 * Sets whether a `fetch` request asks ClickHouse to compress its result.
 * Compression requests send `Accept-Encoding: {@link RESULT_ACCEPT_ENCODING}`
 * and `enable_http_compression=1`, matching {@link clientResultCompression}.
 * Requests without compression send `Accept-Encoding: identity` because
 * ClickHouse compresses by default when the client offers a coding, and undici
 * otherwise sends `gzip, deflate`.
 */
export function applyResultCompression(url: URL, headers: Headers, compression: boolean): void {
  if (compression) {
    headers.set('accept-encoding', RESULT_ACCEPT_ENCODING);
    url.searchParams.set('enable_http_compression', '1');
  } else {
    headers.set('accept-encoding', 'identity');
    url.searchParams.delete('enable_http_compression');
  }
}

/**
 * Maps the result compression setting to the `@clickhouse/client` option. With
 * `response: true`, the driver requests gzip and decompresses the response.
 * With `response: false`, the driver sends no `Accept-Encoding` header and
 * ClickHouse returns an uncompressed result.
 */
export function clientResultCompression(compression: boolean): { response: boolean } {
  return { response: compression };
}

/** Append the ArrowStream format to a query body. */
export function withArrowStreamFormat(sql: string): string {
  return `${sql}\nFORMAT ArrowStream`;
}

/**
 * A request's own settings over {@link ARROW_STREAM_DEFAULTS}, with
 * {@link ARROW_STREAM_SETTINGS} on top.
 *
 * The Arrow settings win: a caller tuning `max_threads` should not silently
 * reintroduce a framing the decoder pays for. A request can turn a default off,
 * e.g. `output_format_arrow_low_cardinality_as_dictionary: 0` for plain strings.
 */
export function withArrowStreamSettings(
  settings: Record<string, string | number | boolean | undefined> | undefined,
): Record<string, string | number | boolean | undefined> {
  return { ...ARROW_STREAM_DEFAULTS, ...settings, ...ARROW_STREAM_SETTINGS };
}
