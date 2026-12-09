import { expect, test } from 'vitest';
import { AllocationMeter } from './allocation.ts';

/** Holds the latest objects, so the optimizing compiler cannot remove their allocation. */
const ring: unknown[] = new Array(1024).fill(null);

/** Allocates `count` objects of 112 bytes each: a 40-byte object, a 32-byte array, and its 40-byte elements store. */
function allocate(count: number): void {
  for (let i = 0; i < count; i++) {
    ring[i & 1023] = { a: i, b: [i, i + 1, i + 2] };
  }
}

test('the meter counts allocation across collections', () => {
  allocate(100_000);
  const count = 2_000_000;
  const meter = new AllocationMeter();
  allocate(count);
  const allocation = meter.stop();
  expect(allocation.minor.count).toBeGreaterThan(0);
  // Background compilation adds code and trusted-space objects, and concurrent
  // sweeping frees pages, without a main-thread collection. Both changed a
  // window's count by up to 0.7 MiB, independent of the window's size.
  expect(Math.abs(allocation.bytes - 112 * count)).toBeLessThan(4 * 2 ** 20);
});
