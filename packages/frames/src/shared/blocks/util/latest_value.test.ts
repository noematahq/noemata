import { BehaviorSubject, Observable } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { BlockSuspendSignal } from '../runtime/engine_errors.ts';
import { LatestValue } from './latest_value.ts';

describe('LatestValue', () => {
  test('disposal unsubscribes a retry whose retry$ already holds a value', async () => {
    let attempts = 0;
    let live = 0;
    const source$ = new Observable<string>((subscriber) => {
      if (++attempts === 1) {
        subscriber.error(new BlockSuspendSignal(null, new BehaviorSubject(1)));
        return;
      }
      live++;
      subscriber.next('retried');
      return () => live--;
    });
    const latest = new LatestValue<string>(null);

    latest.observe(source$);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const retried = { value: latest.read(), live };
    latest.dispose();

    expect({ retried, disposed: live, attempts }).toEqual({
      retried: { value: 'retried', live: 1 },
      disposed: 0,
      attempts: 2,
    });
  });
  test('keeps a stalled failure for the same source, and subscribes again after another failure', async () => {
    const settled = new BlockSuspendSignal(Promise.resolve());
    let stalledSubscriptions = 0;
    const stalled$ = new Observable<string>((subscriber) => {
      stalledSubscriptions++;
      subscriber.error(settled);
    });
    let failingSubscriptions = 0;
    const failing$ = new Observable<string>((subscriber) => {
      if (++failingSubscriptions === 1) {
        subscriber.error(new Error('failed once'));
        return;
      }
      subscriber.next('recovered');
    });
    const latest = new LatestValue<string>(null);

    latest.observe(stalled$);
    await new Promise((resolve) => setTimeout(resolve, 0));
    latest.observe(stalled$);
    const stalled = { error: readError(latest), subscriptions: stalledSubscriptions };
    latest.observe(failing$);
    const failed = readError(latest);
    latest.observe(failing$);
    const recovered = latest.read();
    latest.dispose();

    expect({ stalled, failed, recovered }).toEqual({
      stalled: { error: 'SuspensionStalledError', subscriptions: 2 },
      failed: 'Error',
      recovered: 'recovered',
    });
  });
});

/** The name of the error `read` throws. */
function readError(latest: LatestValue<string>): string {
  try {
    latest.read();
  } catch (error) {
    return (error as Error).name;
  }
  return 'none';
}
