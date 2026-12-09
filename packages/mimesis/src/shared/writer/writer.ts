import type { Envelope } from './envelope.ts';

export interface WriteOptions {
  /**
   * Stop pulling from `items` when the signal aborts. Mandatory but nullable:
   * a source that ends on its own needs no signal, but the caller must say so
   * with an explicit `null` — a live source without one can never be stopped.
   */
  signal: AbortSignal | null;
}

export interface Writer {
  /**
   * Consume the iterable to completion (or until `signal` aborts), batch
   * and persist envelopes. Returns when the source exhausts; for live
   * streams, never returns until the signal aborts.
   */
  write(items: AsyncIterable<Envelope> | Iterable<Envelope>, options: WriteOptions): Promise<void>;
}
