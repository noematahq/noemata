import { withDeadline } from '@noemata/std/abort.ts';
import { serveNativeWorker } from '@noemata/workers/native_worker_protocol.ts';
import { deliverTelemetry } from './deliver_telemetry.ts';
import type { TelemetryWorkerInput } from './telemetry_worker_types.ts';

/** Telemetry worker entry; each task runs one delivery with its configured deadline. */
serveNativeWorker({
  tasks: {
    emitTelemetry: async (input: TelemetryWorkerInput) => ({
      value: await withDeadline(null, input.deliveryTimeoutMs, (signal) =>
        deliverTelemetry(input, { signal, fetchImpl: fetch }),
      ),
      transferList: [],
    }),
  },
  controls: {},
});
