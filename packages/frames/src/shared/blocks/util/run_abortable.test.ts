import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { lastValueFrom } from 'rxjs';
import { SETTLED_ABORT_REASON } from '@noemata/std/abort.ts';
import { runAbortable } from './run_abortable.ts';

it('emits direct work synchronously and closes its lifetime', () => {
  const signals: AbortSignal[] = [];
  const values: number[] = [];
  runAbortable((signal) => {
    signals.push(signal);
    return 7;
  }).subscribe((value) => values.push(value));
  expect(values).toEqual([7]);
  expect(signals.map((signal) => signal.aborted)).toEqual([true]);
});

it('closes the lifetime of work that throws synchronously', () => {
  const signals: AbortSignal[] = [];
  const error = new Error('failed');
  const observed = vi.fn();
  runAbortable((signal) => {
    signals.push(signal);
    throw error;
  }).subscribe({ error: observed });
  expect(observed).toHaveBeenCalledWith(error);
  expect(signals.map((signal) => signal.aborted)).toEqual([true]);
});

it('aborts pending work and suppresses its late result', async () => {
  const signals: AbortSignal[] = [];
  const pending = Promise.withResolvers<number>();
  const observed = vi.fn();
  const subscription = runAbortable((signal) => {
    signals.push(signal);
    return pending.promise;
  }).subscribe(observed);
  subscription.unsubscribe();
  pending.resolve(7);
  await pending.promise;
  expect(observed).not.toHaveBeenCalled();
  expect(signals.map((signal) => signal.aborted)).toEqual([true]);
});

it('uses the shared reason after work settles and a fresh reason on cancellation', async () => {
  const signals: AbortSignal[] = [];
  const work = (result: Promise<number>) =>
    runAbortable((signal) => {
      signals.push(signal);
      return result;
    });
  await lastValueFrom(work(Promise.resolve(1)));
  await lastValueFrom(work(Promise.reject(new Error('failed')))).catch(() => {});
  work(new Promise<number>(() => {}))
    .subscribe()
    .unsubscribe();

  const [completed, failed, cancelled] = signals.map((signal) => signal.reason as DOMException);
  expect({
    completed: completed === SETTLED_ABORT_REASON,
    failed: failed === SETTLED_ABORT_REASON,
    cancelled: cancelled === SETTLED_ABORT_REASON,
    cancelledName: cancelled.name,
  }).toEqual({ completed: true, failed: true, cancelled: false, cancelledName: 'AbortError' });
});

it('awaits a promise created in another JavaScript realm', async () => {
  const promise = runInNewContext('Promise.resolve(7)') as Promise<number>;
  expect(promise instanceof Promise).toBe(false);
  expect(await lastValueFrom(runAbortable(() => promise))).toBe(7);
});
