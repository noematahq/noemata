import { setTimeout as sleep } from 'node:timers/promises';
import { getHeapSpaceStatistics } from 'node:v8';
import { threadId, resourceLimits } from 'node:worker_threads';

/** Buffers the `retain` handler keeps for the thread's lifetime. */
const retained: ArrayBufferLike[] = [];

/** Appends `value` to `log`, whose word 0 counts the values that follow it. */
function append(input: { log: SharedArrayBuffer; value: number }): void {
  const words = new Int32Array(input.log);
  words[1 + Atomics.add(words, 0, 1)] = input.value;
}

/** Handlers of the native backend's test entries. */
export const nativeTaskHandlers = {
  /** Appends to the same log as the `append` control. */
  append: (input: { log: SharedArrayBuffer; value: number }) => {
    append(input);
    return { value: threadId, transferList: [] };
  },
  /** Counts its run in a shared counter and returns the counter's new value. */
  tick: (counter: SharedArrayBuffer) => ({
    value: Atomics.add(new Int32Array(counter), 0, 1) + 1,
    transferList: [],
  }),
  sleep: async (input: { delay: number; value: unknown }) => {
    await sleep(input.delay);
    return { value: { value: input.value, threadId }, transferList: [] };
  },
  identify: (value: unknown) => ({ value: { value, threadId, resourceLimits }, transferList: [] }),
  transfer: (bytes: Uint8Array<ArrayBuffer>) => {
    bytes[0] += 1;
    return { value: bytes, transferList: [bytes.buffer] };
  },
  block: (input: { started: SharedArrayBuffer; release: SharedArrayBuffer }) => {
    Atomics.store(new Int32Array(input.started), 0, threadId);
    Atomics.notify(new Int32Array(input.started), 0);
    Atomics.wait(new Int32Array(input.release), 0, 0);
    return { value: threadId, transferList: [] };
  },
  /** Returns `value` and sets `flag` from a later event-loop turn, after its completion is published. */
  flagAfterReturn: (input: { flag: SharedArrayBuffer; value: unknown }) => {
    setTimeout(() => {
      Atomics.store(new Int32Array(input.flag), 0, 1);
      Atomics.notify(new Int32Array(input.flag), 0);
    }, 0);
    return { value: input.value, transferList: [] };
  },
  /**
   * Repeatedly allocates short-lived objects and returns the committed
   * `new_space` size in bytes.
   */
  churnNewSpace: () => {
    let live: unknown[] = [];
    for (let round = 0; round < 200; round++) {
      for (let index = 0; index < 20_000; index++) {
        live.push({ index, pair: [index, index + 1], label: `x${index}` });
      }
      live = [];
    }
    const newSpace = getHeapSpaceStatistics().find((space) => space.space_name === 'new_space');
    return { value: newSpace?.space_size ?? null, transferList: [] };
  },
  /** Allocates an `ArrayBuffer` and a `SharedArrayBuffer` of the given sizes and keeps both. */
  retain: (input: { arrayBuffer: number; sharedArrayBuffer: number }) => {
    retained.push(
      new ArrayBuffer(input.arrayBuffer),
      new SharedArrayBuffer(input.sharedArrayBuffer),
    );
    return { value: null, transferList: [] };
  },
  fail: () => {
    throw new Error('task failed', { cause: new TypeError('invalid input') });
  },
  uncloneable: () => ({ value: () => undefined, transferList: [] }),
  crash: () => process.exit(1),
  exitWhenIdle: () => {
    setTimeout(() => process.exit(1), 10);
    return { value: null, transferList: [] };
  },
  throwWhenIdle: () => {
    setTimeout(() => {
      throw new Error('idle failure');
    }, 10);
    return { value: null, transferList: [] };
  },
};

/** Controls of the native backend's test entries. */
export const nativeTaskControls = {
  append,
  fail: () => {
    throw new Error('control failed');
  },
};
