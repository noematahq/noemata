import type { Envelope } from './envelope.ts';
import type { Writer, WriteOptions } from './writer.ts';

/**
 * Test-oriented writer: just collects everything into a public array.
 * No batching, no I/O. Use in snapshot tests; pair with `merge`, the
 * tick streams, and the builders to assert end-to-end shape without a
 * live ClickHouse instance.
 */
export class InMemoryWriter implements Writer {
  readonly envelopes: Envelope[] = [];

  async write(
    items: AsyncIterable<Envelope> | Iterable<Envelope>,
    options: WriteOptions,
  ): Promise<void> {
    for await (const item of items) {
      if (options.signal?.aborted) {
        return;
      }
      this.envelopes.push(item);
    }
  }
}
