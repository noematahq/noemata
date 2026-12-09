import { parentPort, workerData } from 'node:worker_threads';
import { serveNativeWorker } from '@noemata/workers/native_worker_protocol.ts';
import { SharedRecordRing } from '@noemata/workers/shared_record_ring.ts';
import { epochNow } from '@noemata/workers/worker_task_timing.ts';
import { ringBytes } from './ring_bytes.mjs';
import { CPU_REQUEST, readRequest, writeCompletion } from './record_codec.mjs';

/** @param {{ plan: unknown, parameters: unknown[], tables: unknown[] }} value */
function noopTask(value) {
  // Touch the decoded fields the way a handler would before running a plan.
  return value.parameters.length + value.tables.length;
}

const RESULT_REFS = [0, 4096, 256, 0, 4352, 128, 0, 4480, 64];

/** @param {{ requests: SharedArrayBuffer, completions: SharedArrayBuffer, spin: number }} options */
function serveRing({ requests, completions, spin }) {
  const input = SharedRecordRing.attach(requests);
  const inputBytes = ringBytes(input);
  const output = SharedRecordRing.attach(completions);
  for (;;) {
    input.waitSync(spin, Infinity);
    const at = input.peek();
    const request = readRequest(input.view, inputBytes, at);
    input.consume();
    const done = output.reserve();
    if (done < 0) {
      throw new Error('Completion ring overflow');
    }
    if (request.id === CPU_REQUEST) {
      const cpu = process.threadCpuUsage();
      writeCompletion(output.view, done, CPU_REQUEST, cpu.user, cpu.system, []);
    } else {
      const startedAt = epochNow();
      const started = performance.now();
      noopTask(request);
      writeCompletion(
        output.view,
        done,
        request.id,
        startedAt,
        performance.now() - started,
        RESULT_REFS,
      );
    }
    output.publish();
  }
}

/** Hand-rolled reply shaped like `serveNativeWorker`, without its interval thread samples. */
function servePost() {
  const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);
  port.on('message', ({ id, name, value }) => {
    if (name === 'cpu') {
      port.postMessage({
        id,
        result: process.threadCpuUsage(),
        timing: { startedAt: 0, runMs: 0 },
      });
      return;
    }
    const startedAt = epochNow();
    const started = performance.now();
    noopTask(value);
    port.postMessage({
      id,
      result: value.tables[0][1],
      timing: { startedAt, runMs: performance.now() - started },
    });
  });
  port.postMessage({ ready: true });
}

if (workerData?.ring !== undefined) {
  serveRing(workerData.ring);
} else if (workerData?.post === true) {
  servePost();
} else {
  serveNativeWorker({
    tasks: {
      noop: (
        /** @type {{ plan: unknown, parameters: unknown[], tables: [string, unknown][] }} */ value,
      ) => {
        noopTask(value);
        return { value: value.tables[0]?.[1], transferList: [] };
      },
      cpu: () => ({ value: process.threadCpuUsage(), transferList: [] }),
    },
    controls: {},
  });
}
