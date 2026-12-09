import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { DeliveryQueue } from './delivery_queue.ts';
import type { DeliveryQueueConfig, DeliveryDropReason } from './delivery_queue.ts';
import { DeliveryQueueError } from './delivery_queue_error.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

function setup(config: DeliveryQueueConfig = {}) {
  const lifetime = new AbortController();
  const started: number[] = [];
  const drops: { value: number; records: number; reason: DeliveryDropReason }[] = [];
  const failures: unknown[] = [];
  let finish: () => void = () => {};
  const queue = new DeliveryQueue<number>(config, {
    signal: lifetime.signal,
    deliver: async (value) => {
      started.push(value);
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(lifetime.signal.reason);
        lifetime.signal.addEventListener('abort', abort, { once: true });
        finish = () => {
          lifetime.signal.removeEventListener('abort', abort);
          resolve();
        };
      });
    },
    dropped: ({ value, records }, reason) => drops.push({ value, records, reason }),
    failed: (error) => failures.push(error),
  });
  cleanup.push(async () => {
    lifetime.abort();
    await queue.close();
  });
  return {
    queue,
    lifetime,
    started,
    drops,
    failures,
    submit: (value: number, bytes = 10) => queue.submit({ value, bytes, records: value }),
    finish: async () => {
      finish();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe('DeliveryQueue', () => {
  it('restores the submitting context for queued deliveries and failures', async () => {
    const context = new AsyncLocalStorage<string>();
    const lifetime = new AbortController();
    const first = Promise.withResolvers<void>();
    const observations: unknown[] = [];
    const queue = new DeliveryQueue<string>(
      {},
      {
        signal: lifetime.signal,
        deliver: async (value) => {
          observations.push({ value, context: context.getStore() });
          if (value === 'first') {
            await first.promise;
          } else {
            throw new Error('failed');
          }
        },
        dropped: () => {},
        failed: () => observations.push({ failed: context.getStore() }),
      },
    );
    try {
      context.run('A', () => queue.submit({ value: 'first', bytes: 1, records: 1 }));
      context.run('B', () => queue.submit({ value: 'second', bytes: 1, records: 1 }));
      first.resolve();
      await queue.flush();
      expect(observations).toEqual([
        { value: 'first', context: 'A' },
        { value: 'second', context: 'B' },
        { failed: 'B' },
      ]);
    } finally {
      first.resolve();
      lifetime.abort();
      await queue.close();
    }
  });

  it('restores the victim context on eviction and cancellation', async () => {
    const context = new AsyncLocalStorage<string>();
    const lifetime = new AbortController();
    const active = Promise.withResolvers<void>();
    const drops: unknown[] = [];
    const queue = new DeliveryQueue<string>(
      { max_pending_batches: 2, overflow: 'drop_oldest' },
      {
        signal: lifetime.signal,
        deliver: () => active.promise,
        dropped: (batch, reason) =>
          drops.push({ value: batch.value, reason, context: context.getStore() }),
        failed: () => {},
      },
    );
    try {
      for (const value of ['A', 'B', 'C']) {
        context.run(value, () => queue.submit({ value, bytes: 1, records: 1 }));
      }
      lifetime.abort();
      active.reject(lifetime.signal.reason);
      await queue.flush();
      expect(drops).toEqual([
        { value: 'B', reason: 'overflow', context: 'B' },
        { value: 'C', reason: 'cancelled', context: 'C' },
        { value: 'A', reason: 'cancelled', context: 'A' },
      ]);
    } finally {
      active.resolve();
      lifetime.abort();
      await queue.close();
    }
  });
  it('bounds batches including active delivery without waiting', async () => {
    const fixture = setup({ max_pending_batches: 2 });
    fixture.submit(1);
    fixture.submit(2);
    fixture.submit(3);
    expect({ started: fixture.started, drops: fixture.drops }).toEqual({
      started: [1],
      drops: [{ value: 3, records: 3, reason: 'overflow' }],
    });
    await fixture.finish();
    expect(fixture.started).toEqual([1, 2]);
    await fixture.finish();
    await fixture.queue.flush();
    fixture.submit(4);
    expect(fixture.started).toEqual([1, 2, 4]);
  });

  it('evicts enough queued batches to satisfy the byte limit', async () => {
    const fixture = setup({ max_pending_bytes: 40, overflow: 'drop_oldest' });
    fixture.submit(1);
    fixture.submit(2);
    fixture.submit(3);
    fixture.submit(4, 30);
    expect(fixture.drops).toEqual([
      { value: 2, records: 2, reason: 'overflow' },
      { value: 3, records: 3, reason: 'overflow' },
    ]);
    await fixture.finish();
    expect(fixture.started).toEqual([1, 4]);
  });

  it('does not evict active delivery or waste queued batches when the incoming batch cannot fit', () => {
    const fixture = setup({ max_pending_bytes: 40, overflow: 'drop_oldest' });
    fixture.submit(1, 30);
    fixture.submit(2, 10);
    fixture.submit(3, 20);
    expect(fixture.drops).toEqual([{ value: 3, records: 3, reason: 'overflow' }]);
  });

  it('rejects an oversized batch without evicting queued data', () => {
    const fixture = setup({ max_pending_bytes: 20, overflow: 'drop_oldest' });
    fixture.submit(1);
    fixture.submit(2);
    fixture.submit(3, 21);
    expect(fixture.drops).toEqual([{ value: 3, records: 3, reason: 'oversized' }]);
  });

  it('drops newest when the active batch occupies the only slot', () => {
    const fixture = setup({ max_pending_batches: 1, overflow: 'drop_oldest' });
    fixture.submit(1);
    fixture.submit(2);
    expect(fixture.drops).toEqual([{ value: 2, records: 2, reason: 'overflow' }]);
  });

  it('close rejects new admission and drains queued deliveries', async () => {
    const fixture = setup();
    fixture.submit(1);
    fixture.submit(2);
    const closing = fixture.queue.close();
    fixture.submit(3);
    await fixture.finish();
    await fixture.finish();
    await closing;
    expect({ started: fixture.started, drops: fixture.drops }).toEqual({
      started: [1, 2],
      drops: [{ value: 3, records: 3, reason: 'closed' }],
    });
  });

  it('cancellation settles flush and reports queued and active loss without delivery failures', async () => {
    const fixture = setup();
    fixture.submit(1);
    fixture.submit(2);
    fixture.lifetime.abort();
    await fixture.queue.flush();
    expect({ drops: fixture.drops, failures: fixture.failures }).toEqual({
      drops: [
        { value: 2, records: 2, reason: 'cancelled' },
        { value: 1, records: 1, reason: 'cancelled' },
      ],
      failures: [],
    });
  });

  it.each([0, -1, 1.5, Infinity, NaN])('rejects invalid limits: %s', (limit) => {
    expect(() => setup({ max_pending_bytes: limit })).toThrow(DeliveryQueueError);
  });
});
