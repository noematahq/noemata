import { describe, expect, test, vi } from 'vitest';
import { BlockRuntimeZone } from './zone.ts';

function createZone() {
  const onInvalidate = vi.fn();
  const onSettle = vi.fn();
  const zone = new BlockRuntimeZone({ parent: null, onInvalidate, onSettle });
  return { zone, onInvalidate, onSettle };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('BlockRuntimeZone blocking tasks', () => {
  test('adding a blocking task invalidates; a non-blocking task does not', async () => {
    const { zone, onInvalidate } = createZone();

    const nonBlocking = deferred();
    const nonBlockingTask = zone.run(() => nonBlocking.promise);
    expect(onInvalidate).not.toHaveBeenCalled();

    const blocking = deferred();
    const blockingTask = zone.run(() => blocking.promise, { blocking: true });
    expect(onInvalidate).toHaveBeenCalledTimes(1);

    nonBlocking.resolve();
    blocking.resolve();
    await Promise.all([nonBlockingTask, blockingTask]);
  });

  test('a paused zone swallows the blocking task-add invalidation', async () => {
    const { zone, onInvalidate } = createZone();

    zone.pauseNotifications();
    const { promise, resolve } = deferred();
    const task = zone.run(() => promise, { blocking: true });
    expect(onInvalidate).not.toHaveBeenCalled();
    zone.resumeNotifications();

    resolve();
    await task;
    // Completion still invalidates (the existing wake-up path).
    expect(onInvalidate).toHaveBeenCalledTimes(1);
  });

  test('hasPendingBlockingTasks tracks only own blocking tasks', async () => {
    const { zone } = createZone();
    const child = zone.child();

    expect(zone.hasPendingBlockingTasks()).toBe(false);

    const nonBlocking = deferred();
    const nonBlockingTask = zone.run(() => nonBlocking.promise);
    expect(zone.hasPendingBlockingTasks()).toBe(false);

    // A child's blocking task belongs to the child block, not this one.
    const childBlocking = deferred();
    const childTask = child.run(() => childBlocking.promise, { blocking: true });
    expect(zone.hasPendingBlockingTasks()).toBe(false);
    expect(child.hasPendingBlockingTasks()).toBe(true);

    const blocking = deferred();
    const blockingTask = zone.run(() => blocking.promise, { blocking: true });
    expect(zone.hasPendingBlockingTasks()).toBe(true);

    blocking.resolve();
    await blockingTask;
    expect(zone.hasPendingBlockingTasks()).toBe(false);

    nonBlocking.resolve();
    childBlocking.resolve();
    await Promise.all([nonBlockingTask, childTask]);
    expect(child.hasPendingBlockingTasks()).toBe(false);
  });

  test('cancelPendingTasks clears blocking state', () => {
    const { zone } = createZone();

    const { promise } = deferred();
    void zone.run(() => promise, { blocking: true });
    expect(zone.hasPendingBlockingTasks()).toBe(true);

    zone.cancelPendingTasks();
    expect(zone.hasPendingBlockingTasks()).toBe(false);
    expect(zone.isSettled()).toBe(true);
  });
});
