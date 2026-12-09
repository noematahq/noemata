import { Worker } from 'node:worker_threads';
import { afterEach, expect, it } from 'vitest';
import { SharedRecordRing } from './shared_record_ring.ts';
import { WorkerPoolError } from './worker_pool_error.ts';

const workers: Worker[] = [];

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.terminate()));
});

function echo(capacity: number) {
  const requests = SharedRecordRing.create(capacity, 8);
  const completions = SharedRecordRing.create(capacity, 8);
  const worker = new Worker(new URL('./testing/ring_echo.ts', import.meta.url), {
    workerData: { requests: requests.buffer, completions: completions.buffer },
  });
  workers.push(worker);
  return { requests, completions, worker };
}

it('rejects a capacity that is not a power of two', () => {
  expect(() => SharedRecordRing.create(3, 8)).toThrow(WorkerPoolError);
});

it('attaches with the capacity and record stride stored in the buffer', () => {
  const ring = SharedRecordRing.attach(SharedRecordRing.create(4, 12).buffer);
  expect({ capacity: ring.capacity, recordBytes: ring.recordBytes }).toEqual({
    capacity: 4,
    recordBytes: 16,
  });
  expect(() => SharedRecordRing.attach(new SharedArrayBuffer(512))).toThrow(WorkerPoolError);
});

it('reports a full ring and frees slots as the consumer reads', () => {
  const ring = SharedRecordRing.create(2, 8);
  ring.view.setUint32(ring.reserve(), 1, true);
  ring.view.setUint32(ring.reserve(1), 2, true);
  expect(ring.reserve(2)).toBe(-1);
  ring.publish(2);
  expect(ring.reserve()).toBe(-1);
  expect(ring.view.getUint32(ring.peek(), true)).toBe(1);
  ring.consume();
  expect(ring.view.getUint32(ring.peek(), true)).toBe(2);
  ring.consume();
  expect({ peek: ring.peek(), reserve: ring.reserve() }).toEqual({
    peek: -1,
    reserve: 0,
  });
});

it('returns from waitSync when its timeout passes or a record is available', () => {
  const ring = SharedRecordRing.create(2, 8);
  const started = performance.now();
  expect(ring.waitSync(10, 20)).toBe(false);
  expect(performance.now() - started).toBeGreaterThanOrEqual(19);
  ring.publish();
  expect(ring.waitSync(0, Infinity)).toBe(true);
});

it('resolves a pending waitAsync on wake without a record', async () => {
  const ring = SharedRecordRing.create(2, 8);
  const wait = ring.waitAsync();
  expect(wait).not.toBeNull();
  ring.wake();
  await expect(wait).resolves.toBe('ok');
  ring.unpark();
  expect(ring.peek()).toBe(-1);
});

it('exposes record fields to Atomics through its words', () => {
  const ring = SharedRecordRing.create(2, 8);
  const at = ring.reserve(1);
  expect(Atomics.compareExchange(ring.words, at / 4 + 1, 0, 2)).toBe(0);
  expect(ring.view.getInt32(at + 4, true)).toBe(2);
});

it('round-trips records through a blocked worker across ring wrap-around', async () => {
  const { requests, completions } = echo(4);
  const received: number[] = [];
  let sent = 0;
  while (received.length < 1000) {
    while (sent < 1000 && requests.reserve() >= 0) {
      requests.view.setUint32(requests.reserve(), sent++, true);
      requests.publish();
    }
    await completions.waitAsync();
    completions.unpark();
    for (let at = completions.peek(); at >= 0; at = completions.peek()) {
      received.push(completions.view.getUint32(at, true));
      completions.consume();
    }
  }
  expect(received).toEqual(Array.from({ length: 1000 }, (_, index) => index + 1));
});

it('terminates a worker parked in Atomics.wait', async () => {
  const { requests, completions, worker } = echo(4);
  requests.view.setUint32(requests.reserve(), 41, true);
  requests.publish();
  await completions.waitAsync();
  expect(completions.view.getUint32(completions.peek(), true)).toBe(42);
  const exit = new Promise((resolve) => worker.once('exit', resolve));
  await worker.terminate();
  await expect(exit).resolves.toBe(1);
});
