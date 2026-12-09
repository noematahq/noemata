/**
 * The two shapes a ClickHouse result stream takes, one per client: the Node
 * `@clickhouse/client` yields a `Readable` (async-iterable), the browser
 * `@clickhouse/client-web` a `ReadableStream`.
 */
export type ClickHouseByteStream = ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

/**
 * Concatenate a ClickHouse result stream into a single buffer.
 *
 * A `ReadableStream` is read through a reader rather than with `for await`:
 * async iteration over a stream is `ReadableStream.prototype[Symbol.asyncIterator]`,
 * which WebKit does not implement, so `for await` throws `undefined is not a
 * function` in Safari and every query fails. `getReader()` is supported
 * everywhere. Async iterables (the Node client, the chDB test shim) keep the
 * `for await` path — they have no reader.
 */
export async function collectStreamBytes(stream: ClickHouseByteStream): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  const push = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    totalLength += chunk.byteLength;
  };

  if ('getReader' in stream) {
    const reader = stream.getReader();
    try {
      for (let read = await reader.read(); !read.done; read = await reader.read()) {
        push(read.value);
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    for await (const chunk of stream) {
      push(chunk);
    }
  }

  const buffer = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer;
}
