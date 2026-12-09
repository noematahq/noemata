import { afterEach, describe, expect, test, vi } from 'vitest';
import { createTimerangeClock } from './timerange_clock.ts';
import { createTimerangeEvaluation } from './timerange_context.ts';

const MINUTE = 60_000;
const T0 = 1_800_000_000_000;

function setNow(now: number): void {
  vi.spyOn(Date, 'now').mockReturnValue(now);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createTimerangeEvaluation', () => {
  test('without a clock, starts at the current time', () => {
    setNow(T0);
    const first = createTimerangeEvaluation();
    setNow(T0 + 5 * MINUTE);
    const second = createTimerangeEvaluation();

    expect({ first: first.now, second: second.now }).toEqual({
      first: T0,
      second: T0 + 5 * MINUTE,
    });
  });

  test('evaluations that share a clock start at the same instant', () => {
    const clock = createTimerangeClock();
    setNow(T0);
    const first = createTimerangeEvaluation(clock);
    setNow(T0 + 5 * MINUTE);
    const second = createTimerangeEvaluation(clock);

    expect({ first: first.now, second: second.now }).toEqual({ first: T0, second: T0 });
  });

  test('the clock is stamped by its first read, not when it is created', () => {
    setNow(T0);
    const clock = createTimerangeClock();
    setNow(T0 + 5 * MINUTE);

    expect(createTimerangeEvaluation(clock).now).toBe(T0 + 5 * MINUTE);
  });

  test('invalidate re-stamps the clock for evaluations created afterwards', () => {
    const clock = createTimerangeClock();
    setNow(T0);
    const first = createTimerangeEvaluation(clock);
    const sibling = createTimerangeEvaluation(clock);
    setNow(T0 + 2 * MINUTE);
    first.invalidate();
    setNow(T0 + 5 * MINUTE);
    const next = createTimerangeEvaluation(clock);

    expect({ first: first.now, sibling: sibling.now, next: next.now }).toEqual({
      first: T0 + 2 * MINUTE,
      // An open scope keeps the instant its window was resolved against.
      sibling: T0,
      next: T0 + 2 * MINUTE,
    });
  });
});
