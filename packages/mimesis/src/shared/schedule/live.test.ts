import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { live } from './live.ts';

describe('live', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('terminates immediately when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const stream = live({ tickEvery: 100, signal: ac.signal }).ticks();
    const iter = stream[Symbol.asyncIterator]();
    await expect(iter.next()).resolves.toEqual({ value: undefined, done: true });
  });

  it('emits a tick after each interval and stops on abort', async () => {
    const ac = new AbortController();
    const stream = live({ tickEvery: 100, signal: ac.signal }).ticks();
    const iter = stream[Symbol.asyncIterator]();
    const first = iter.next();
    await vi.advanceTimersByTimeAsync(100);
    const r1 = await first;
    expect(r1.done).toBe(false);
    expect(r1.value).toBe(new Date('2026-01-01T00:00:00.100Z').getTime());

    const second = iter.next();
    await vi.advanceTimersByTimeAsync(100);
    const r2 = await second;
    expect(r2.done).toBe(false);
    expect(r2.value).toBe(new Date('2026-01-01T00:00:00.200Z').getTime());

    const third = iter.next();
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    await expect(third).resolves.toEqual({ value: undefined, done: true });
  });

  it('rejects non-positive intervals', () => {
    expect(() => live({ tickEvery: 0 })).toThrow(/tickEvery must be > 0/);
  });
});
