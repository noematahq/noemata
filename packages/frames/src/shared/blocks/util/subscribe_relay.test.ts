import { config, Subject, throwError } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { subscribeRelay } from './subscribe_relay.ts';

describe('subscribeRelay', () => {
  test('forwards next values to the sink', () => {
    const source = new Subject<number>();
    const received: number[] = [];
    const sub = subscribeRelay(source, (v) => received.push(v));

    source.next(1);
    source.next(2);

    expect(received).toEqual([1, 2]);
    sub.unsubscribe();
  });

  test('swallows a terminal error rather than reporting it unhandled', async () => {
    const unhandled: unknown[] = [];
    const previousOnUnhandledError = config.onUnhandledError;
    config.onUnhandledError = (error) => unhandled.push(error);

    try {
      const received: number[] = [];
      subscribeRelay(
        throwError(() => new Error('boom')),
        (v: number) => received.push(v),
      );
      // rxjs `reportUnhandledError` schedules on a macrotask — give it a tick.
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(received).toEqual([]);
      expect(unhandled).toEqual([]);
    } finally {
      config.onUnhandledError = previousOnUnhandledError;
    }
  });
});
