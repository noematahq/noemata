import { workerData } from 'node:worker_threads';
import { SharedRecordRing } from '../shared_record_ring.ts';

const { requests, completions } = workerData as {
  requests: SharedArrayBuffer;
  completions: SharedArrayBuffer;
};
const input = SharedRecordRing.attach(requests);
const output = SharedRecordRing.attach(completions);
for (;;) {
  input.waitSync(100, Infinity);
  const value = input.view.getUint32(input.peek(), true);
  input.consume();
  let at = output.reserve();
  while (at < 0) {
    at = output.reserve();
  }
  output.view.setUint32(at, value + 1, true);
  output.publish();
}
