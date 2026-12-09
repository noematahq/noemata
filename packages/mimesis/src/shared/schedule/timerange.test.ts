import { describe, expect, it } from 'vitest';
import { collect } from '../stream/collect.ts';
import { timerange } from './timerange.ts';

describe('timerange', () => {
  it('emits ticks from start (inclusive) to end (exclusive)', async () => {
    const ticks = timerange(1000, 1300).interval(100).ticks();
    await expect(collect(ticks)).resolves.toEqual([1000, 1100, 1200]);
  });

  it('emits nothing when start >= end', async () => {
    await expect(collect(timerange(500, 500).interval(50).ticks())).resolves.toEqual([]);
  });

  it('rejects non-positive intervals', () => {
    expect(() => timerange(0, 100).interval(0)).toThrow(/Interval must be > 0/);
  });

  it('rate(N) multiplies generator calls per tick', async () => {
    const calls: number[] = [];
    const stream = timerange(0, 30)
      .interval(10)
      .rate(3)
      .generator((t) => {
        calls.push(t);
        return { trace: { stub: t } } as never;
      });
    await collect(stream);
    expect(calls).toEqual([0, 0, 0, 10, 10, 10, 20, 20, 20]);
  });

  it('flattens single, array, and iterable returns', async () => {
    const single = timerange(0, 10)
      .interval(10)
      .generator((t) => `t${t}`);
    const arr = timerange(0, 10)
      .interval(10)
      .generator((t) => [`a${t}`, `b${t}`]);
    function* gen(t: number) {
      yield `g${t}-1`;
      yield `g${t}-2`;
    }
    const iter = timerange(0, 10).interval(10).generator(gen);
    await expect(collect(single)).resolves.toEqual(['t0']);
    await expect(collect(arr)).resolves.toEqual(['a0', 'b0']);
    await expect(collect(iter)).resolves.toEqual(['g0-1', 'g0-2']);
  });
});
