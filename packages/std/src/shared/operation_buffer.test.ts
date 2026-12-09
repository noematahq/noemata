import { describe, expect, it, vi } from 'vitest';
import { createOperationBuffer } from './operation_buffer.ts';

describe('createOperationBuffer', () => {
  it('sends items pushed in one turn as one flush, answering each on its own', async () => {
    const flushes: number[][] = [];
    const buffer = createOperationBuffer<number, string>({
      flush: async (items) => {
        flushes.push(items);
        return items.map((item) =>
          item % 2 === 0 ? { success: `even:${item}` } : { error: new Error(`odd:${item}`) },
        );
      },
    });
    const settled = await Promise.allSettled([1, 2, 3, 4].map((item) => buffer.push(item)));
    expect(flushes).toEqual([[1, 2, 3, 4]]);
    expect(settled.map((result) => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
    expect(settled[1]).toEqual({ status: 'fulfilled', value: 'even:2' });
    expect(settled[2]).toMatchObject({ status: 'rejected', reason: { message: 'odd:3' } });
  });

  it('lets callers that resume from one flush share the next', async () => {
    const flushes: string[][] = [];
    const buffer = createOperationBuffer<string, null>({
      flush: async (items) => {
        flushes.push(items);
        return items.map(() => ({ success: null }));
      },
    });
    // Each caller issues two operations in sequence; the second of every
    // caller lands in the same flush, because they all resume in the turn
    // the first flush settles in.
    await Promise.all(
      ['a', 'b', 'c'].map(async (caller) => {
        await buffer.push(`${caller}-1`);
        await buffer.push(`${caller}-2`);
      }),
    );
    expect(flushes).toEqual([
      ['a-1', 'b-1', 'c-1'],
      ['a-2', 'b-2', 'c-2'],
    ]);
  });

  it('fails every item in a flush that throws', async () => {
    const buffer = createOperationBuffer<number, null>({
      flush: async () => {
        throw new Error('store down');
      },
    });
    const settled = await Promise.allSettled([buffer.push(1), buffer.push(2)]);
    expect(settled.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(settled[0]).toMatchObject({ reason: { message: 'store down' } });
  });

  it('fails a flush that answers the wrong number of outcomes, or leaves one unanswered', async () => {
    const short = createOperationBuffer<number, null>({
      flush: async () => [{ success: null }],
    });
    const settled = await Promise.allSettled([short.push(1), short.push(2)]);
    expect(settled.map((result) => result.status)).toEqual(['rejected', 'rejected']);

    const sparse = createOperationBuffer<number, null>({
      flush: async (items) => {
        const answers = new Array<{ success: null }>(items.length);
        answers[0] = { success: null };
        return answers;
      },
    });
    const holes = await Promise.allSettled([sparse.push(1), sparse.push(2)]);
    expect(holes.map((result) => result.status)).toEqual(['rejected', 'rejected']);
    expect(holes[1]).toMatchObject({ reason: { message: expect.stringContaining('unanswered') } });
  });

  it('bounds a flush at maxOperations without losing items', async () => {
    const flushes: number[][] = [];
    const buffer = createOperationBuffer<number, null>({
      flush: async (items) => {
        flushes.push(items);
        return items.map(() => ({ success: null }));
      },
      maxOperations: 3,
    });
    await Promise.all(Array.from({ length: 7 }, (unused, index) => buffer.push(index)));
    expect(flushes.map((flush) => flush.length)).toEqual([3, 3, 1]);
    expect(flushes.flat().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('flush() sends what is queued now and waits for it', async () => {
    let flushed = 0;
    const buffer = createOperationBuffer<number, null>({
      flush: async (items) => {
        flushed += items.length;
        return items.map(() => ({ success: null }));
      },
    });
    const pushed = buffer.push(1);
    await buffer.flush();
    expect(flushed).toBe(1);
    await pushed;
    // Nothing queued: a no-op.
    await buffer.flush();
    expect(flushed).toBe(1);
  });

  it('collects the items queued within windowMs of the first into one flush', async () => {
    vi.useFakeTimers();
    try {
      const flushes: number[][] = [];
      const buffer = createOperationBuffer<number, null>({
        windowMs: 20,
        flush: async (items) => {
          flushes.push(items);
          return items.map(() => ({ success: null }));
        },
      });
      const pushed = [buffer.push(1)];
      await vi.advanceTimersByTimeAsync(15);
      pushed.push(buffer.push(2));
      await vi.advanceTimersByTimeAsync(4);
      expect(flushes).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(flushes).toEqual([[1, 2]]);
      // The next window starts at the next item.
      pushed.push(buffer.push(3));
      await vi.advanceTimersByTimeAsync(20);
      await Promise.all(pushed);
      expect(flushes).toEqual([[1, 2], [3]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects a non-positive maxOperations and a negative windowMs', () => {
    expect(() =>
      createOperationBuffer<number, null>({ flush: async () => [], maxOperations: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      createOperationBuffer<number, null>({ flush: async () => [], windowMs: -1 }),
    ).toThrow(RangeError);
  });
});
