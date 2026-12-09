import { serveNativeWorker } from '../native_worker_protocol.ts';
import { identifyTask } from './identify_task.ts';

serveNativeWorker({
  tasks: {
    identify: async (input: { delay: number; fail?: boolean }) => ({
      value: await identifyTask(input),
      transferList: [],
    }),
    transfer: (bytes: Uint8Array<ArrayBuffer>) => {
      bytes[0] += 1;
      return { value: bytes, transferList: [bytes.buffer] };
    },
    crash: () => process.exit(1),
  },
  controls: {},
});
