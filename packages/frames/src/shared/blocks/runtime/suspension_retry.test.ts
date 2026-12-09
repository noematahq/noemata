import { BehaviorSubject, Subject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { defer } from '@noemata/std/defer.ts';
import { BlockSuspendSignal } from './engine_errors.ts';
import { SuspensionRetry } from './suspension_retry.ts';

describe('SuspensionRetry', () => {
  test('retries once the promise settles, also after a rejection', async () => {
    const resolved = defer<void>();
    const rejected = defer<void>();
    const log: string[] = [];
    const first = new SuspensionRetry();
    const second = new SuspensionRetry();

    const outcomes = [
      first.schedule(new BlockSuspendSignal(resolved.asPromise()), () => log.push('resolved')),
      second.schedule(new BlockSuspendSignal(rejected.asPromise()), () => log.push('rejected')),
    ];
    const before = [...log];
    resolved.resolve();
    rejected.reject(new Error('failed'));
    await Promise.allSettled([resolved.asPromise(), rejected.asPromise()]);
    await Promise.resolve();

    expect({ outcomes, before, log }).toEqual({
      outcomes: ['scheduled', 'scheduled'],
      before: [],
      log: ['resolved', 'rejected'],
    });
  });

  test('retries in a later microtask on the first emission of retry$, also when it holds a value', async () => {
    const later$ = new Subject<void>();
    const ready$ = new BehaviorSubject<number>(1);
    const log: string[] = [];
    const waiting = new SuspensionRetry();
    const ready = new SuspensionRetry();

    waiting.schedule(new BlockSuspendSignal(null, later$), () => log.push('later'));
    ready.schedule(new BlockSuspendSignal(null, ready$), () => log.push('ready'));
    const afterSchedule = [...log];
    later$.next();
    later$.next();
    const afterEmit = [...log];
    await flushMicrotasks();

    expect({ afterSchedule, afterEmit, log, observed: later$.observed }).toEqual({
      afterSchedule: [],
      afterEmit: [],
      log: ['ready', 'later'],
      observed: false,
    });
  });

  test('reports a signal without a promise or retry$ as unretryable', () => {
    expect(new SuspensionRetry().schedule(new BlockSuspendSignal(), () => {})).toBe('unretryable');
  });

  test('cancel and a newer schedule drop the scheduled retry, also after retry$ emitted', async () => {
    const first$ = new Subject<void>();
    const second$ = new Subject<void>();
    const log: string[] = [];
    const retry = new SuspensionRetry();

    retry.schedule(new BlockSuspendSignal(null, first$), () => log.push('first'));
    first$.next();
    retry.schedule(new BlockSuspendSignal(null, second$), () => log.push('second'));
    second$.next();
    retry.cancel();
    await flushMicrotasks();

    expect({ log, observed: [first$.observed, second$.observed] }).toEqual({
      log: [],
      observed: [false, false],
    });
  });

  test('reports the signal the previous retry waited for as stalled until progress', async () => {
    const signal = new BlockSuspendSignal(null, new BehaviorSubject(1));
    const retry = new SuspensionRetry();
    const outcomes: string[] = [];
    let retries = 0;
    const attempt = (): void => {
      retries++;
      outcomes.push(retry.schedule(signal, attempt));
    };

    outcomes.push(retry.schedule(signal, attempt));
    await flushMicrotasks();
    retry.progressed();
    outcomes.push(retry.schedule(signal, () => {}));

    expect({ outcomes, retries }).toEqual({
      outcomes: ['scheduled', 'stalled', 'scheduled'],
      retries: 1,
    });
    retry.cancel();
  });
});

/** Waits until the microtasks queued so far, and the ones they queue, have run. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
