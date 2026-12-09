import { describe, expect, it } from 'vitest';
import { mapConcurrent } from './map_concurrent.ts';

describe('mapConcurrent', () => {
  it('returns results in input order', async () => {
    const items = [1, 2, 3, 4, 5];
    const results = await mapConcurrent(items, 2, async (item) => item * 10);
    expect(results).toEqual([10, 20, 30, 40, 50]);
  });

  it('caps in-flight calls at concurrency', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await mapConcurrent(
      Array.from({ length: 20 }, (_, i) => i),
      3,
      async (n) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        // Yield twice so every worker actually holds the slot before the next
        // one starts — a single `await Promise.resolve()` is not enough to
        // interleave microtasks reliably.
        await Promise.resolve();
        await Promise.resolve();
        inFlight -= 1;
        return n;
      },
    );
    expect(results).toHaveLength(20);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });

  it('resolves to [] for an empty input without invoking the mapper', async () => {
    let called = 0;
    const results = await mapConcurrent<number, number>([], 4, async () => {
      called += 1;
      return 0;
    });
    expect(results).toEqual([]);
    expect(called).toBe(0);
  });

  it('propagates the first mapper rejection', async () => {
    const attempt = mapConcurrent([1, 2, 3], 2, async (item) => {
      if (item === 2) {
        throw new Error('boom');
      }
      return item;
    });
    await expect(attempt).rejects.toThrow('boom');
  });

  it('starts no further item after a mapper rejects', async () => {
    const started: number[] = [];
    const attempt = mapConcurrent([1, 2, 3, 4, 5, 6], 2, async (item) => {
      started.push(item);
      await Promise.resolve();
      if (item === 1) {
        throw new Error('boom');
      }
      return item;
    });
    await expect(attempt).rejects.toThrow('boom');
    // Let the surviving worker reach its next pull.
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toEqual([1, 2]);
  });

  it('rejects a non-positive-integer concurrency', async () => {
    await expect(mapConcurrent([1], 0, async (x) => x)).rejects.toThrow(/positive integer, got 0/);
    await expect(mapConcurrent([1], 1.5, async (x) => x)).rejects.toThrow(
      /positive integer, got 1.5/,
    );
  });
});
