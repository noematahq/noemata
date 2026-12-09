import { AsyncLocalStorage } from 'node:async_hooks';
import { DeliveryQueueError } from './delivery_queue_error.ts';

export interface DeliveryQueueConfig {
  max_pending_batches?: number;
  max_pending_bytes?: number;
  overflow?: 'drop_newest' | 'drop_oldest';
}

export type DeliveryDropReason = 'overflow' | 'oversized' | 'closed' | 'cancelled';

export interface DeliveryBatch<T> {
  value: T;
  bytes: number;
  records: number;
}

interface DeliveryQueueOptions<T> {
  signal: AbortSignal;
  deliver: (value: T) => Promise<void>;
  dropped: (batch: DeliveryBatch<T>, reason: DeliveryDropReason) => void;
  failed: (error: unknown, batch: DeliveryBatch<T>) => void;
}

interface PendingBatch<T> extends DeliveryBatch<T> {
  inContext: ReturnType<typeof AsyncLocalStorage.snapshot>;
}

/** Bound queued and active payloads; admission never waits or interrupts active delivery. */
export class DeliveryQueue<T> {
  readonly #queue: PendingBatch<T>[] = [];
  readonly #waiters = new Set<() => void>();
  readonly #options: DeliveryQueueOptions<T>;
  readonly #config: Required<DeliveryQueueConfig>;
  readonly #onAbort: () => void;
  #bytes = 0;
  #active = false;
  #closed = false;

  constructor(config: DeliveryQueueConfig, options: DeliveryQueueOptions<T>) {
    this.#config = {
      max_pending_batches: config.max_pending_batches ?? 64,
      max_pending_bytes: config.max_pending_bytes ?? 64 * 1024 * 1024,
      overflow: config.overflow ?? 'drop_newest',
    };
    for (const value of [this.#config.max_pending_batches, this.#config.max_pending_bytes]) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new DeliveryQueueError('Delivery queue limits must be positive safe integers');
      }
    }
    this.#options = options;
    if (this.#config.overflow !== 'drop_newest' && this.#config.overflow !== 'drop_oldest') {
      throw new DeliveryQueueError('Invalid delivery queue overflow policy');
    }
    const onAbort = () => {
      this.#closed = true;
      for (const batch of this.#queue.splice(0)) {
        this.#bytes -= batch.bytes;
        batch.inContext(() => options.dropped(batch, 'cancelled'));
      }
      this.#settle();
    };
    this.#onAbort = onAbort;
    if (options.signal.aborted) {
      this.#onAbort();
    } else {
      options.signal.addEventListener('abort', this.#onAbort, { once: true });
    }
  }

  /** Enqueue synchronously; overflow and closed admission are reported through dropped. */
  submit(batch: DeliveryBatch<T>): void {
    if (
      !Number.isSafeInteger(batch.bytes) ||
      batch.bytes < 0 ||
      !Number.isSafeInteger(batch.records) ||
      batch.records < 0
    ) {
      throw new DeliveryQueueError('Batch sizes must be non-negative safe integers');
    }
    if (this.#closed) {
      this.#options.dropped(batch, 'closed');
      return;
    }
    if (batch.bytes > this.#config.max_pending_bytes) {
      this.#options.dropped(batch, 'oversized');
      return;
    }
    const fits = () =>
      this.#queue.length + Number(this.#active) < this.#config.max_pending_batches &&
      this.#bytes + batch.bytes <= this.#config.max_pending_bytes;
    if (!fits() && this.#config.overflow === 'drop_oldest') {
      // Do not evict queued batches if active bytes alone prevent admitting the incoming batch.
      const queuedBytes = this.#queue.reduce((total, pending) => total + pending.bytes, 0);
      if (
        this.#bytes - queuedBytes + batch.bytes <= this.#config.max_pending_bytes &&
        Number(this.#active) < this.#config.max_pending_batches
      ) {
        while (!fits() && this.#queue.length > 0) {
          const dropped = this.#queue.shift()!;
          this.#bytes -= dropped.bytes;
          dropped.inContext(() => this.#options.dropped(dropped, 'overflow'));
        }
      }
    }
    if (!fits()) {
      this.#options.dropped(batch, 'overflow');
      return;
    }
    this.#bytes += batch.bytes;
    this.#queue.push({ ...batch, inContext: AsyncLocalStorage.snapshot() });
    this.#pump();
  }

  /** Wait for all accepted deliveries, including queued batches. */
  flush(): Promise<void> {
    return this.#active || this.#queue.length > 0
      ? new Promise((resolve) => this.#waiters.add(resolve))
      : Promise.resolve();
  }

  /** Stop admission and drain; the owner signal may cancel the drain. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.flush();
    this.#options.signal.removeEventListener('abort', this.#onAbort);
  }

  #pump(): void {
    if (this.#active || this.#options.signal.aborted) {
      return;
    }
    const batch = this.#queue.shift();
    if (batch === undefined) {
      this.#settle();
      return;
    }
    this.#active = true;
    void batch.inContext(async () => {
      try {
        await this.#options.deliver(batch.value);
      } catch (error) {
        if (this.#options.signal.aborted) {
          this.#options.dropped(batch, 'cancelled');
        } else {
          this.#options.failed(error, batch);
        }
      } finally {
        this.#bytes -= batch.bytes;
        this.#active = false;
        this.#pump();
        this.#settle();
      }
    });
  }

  #settle(): void {
    if (!this.#active && this.#queue.length === 0) {
      for (const resolve of this.#waiters) {
        resolve();
      }
      this.#waiters.clear();
    }
  }
}
