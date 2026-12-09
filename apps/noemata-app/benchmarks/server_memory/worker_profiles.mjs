import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** @param {import('node:inspector/promises').Session} session @param {string} directory */
export async function workerProfiles(session, directory) {
  /** @type {Map<string, import('./types.ts').InspectedWorker>} */
  const workers = new Map();
  /** @type {Map<string, {resolve: (value: {profile: unknown}) => void, reject: (error: Error) => void, timeout: ReturnType<typeof setTimeout>}>} */
  const pending = new Map();
  let nextId = 0;
  let sampling = false;
  /** @param {import('./types.ts').InspectedWorker} worker @param {string} method @param {Record<string, unknown>} params @returns {Promise<{profile: unknown}>} */
  function request(worker, method, params = {}) {
    const id = ++nextId;
    const key = `${worker.sessionId}:${id}`;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(key);
        reject(new Error(`Worker inspector timeout: ${method}`));
      }, 60000);
      pending.set(key, { resolve, reject, timeout });
      session
        .post('NodeWorker.sendMessageToWorker', {
          sessionId: worker.sessionId,
          message: JSON.stringify({ id, method, params }),
        })
        .catch((error) => {
          clearTimeout(timeout);
          pending.delete(key);
          reject(error);
        });
    });
  }
  /** @param {import('./types.ts').InspectedWorker} worker */
  const start = (worker) =>
    request(worker, 'HeapProfiler.startSampling', {
      samplingInterval: 65536,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
  session.on('NodeWorker.attachedToWorker', ({ params }) => {
    /** @type {import('./types.ts').InspectedWorker} */
    const worker = { ...params, snapshot: null, starting: Promise.resolve() };
    workers.set(params.sessionId, worker);
    appendFileSync(join(directory, 'worker-inspector.jsonl'), JSON.stringify(params) + '\n');
    worker.starting = sampling ? start(worker) : Promise.resolve();
  });
  session.on('NodeWorker.receivedMessageFromWorker', ({ params }) => {
    const message = JSON.parse(params.message);
    const worker = workers.get(params.sessionId);
    if (message.method === 'HeapProfiler.addHeapSnapshotChunk' && worker?.snapshot) {
      appendFileSync(worker.snapshot, message.params.chunk);
    }
    const key = `${params.sessionId}:${message.id}`;
    const waiter = pending.get(key);
    if (waiter) {
      clearTimeout(waiter.timeout);
      pending.delete(key);
      if (message.error) {
        waiter.reject(new Error(JSON.stringify(message.error)));
      } else {
        waiter.resolve(message.result);
      }
    }
  });
  session.on('NodeWorker.detachedFromWorker', ({ params }) => {
    workers.delete(params.sessionId);
  });
  await session.post('NodeWorker.enable', { waitForDebuggerOnStart: false });
  /** @param {string} id @param {string} action */
  return async (id, action) => {
    if (action === 'start') {
      sampling = true;
    }
    await Promise.all(
      [...workers.values()].map(async (worker) => {
        await worker.starting;
        const suffix = `worker-${worker.workerInfo.workerId}`;
        if (action === 'start') {
          await start(worker);
        }
        if (action === 'stop') {
          const { profile } = await request(worker, 'HeapProfiler.stopSampling');
          writeFileSync(join(directory, `${id}-${suffix}.heapprofile`), JSON.stringify(profile));
        }
        if (action === 'snapshot') {
          worker.snapshot = join(directory, `${id}-${suffix}.heapsnapshot`);
          writeFileSync(worker.snapshot, '');
          await request(worker, 'HeapProfiler.takeHeapSnapshot');
          worker.snapshot = null;
        }
      }),
    );
    if (action === 'stop') {
      sampling = false;
    }
  };
}
