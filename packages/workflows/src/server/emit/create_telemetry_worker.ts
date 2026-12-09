import type { WorkerTaskRegistry } from '@noemata/workers/worker_pool_types.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeSQLTable } from '@noemata/frames/shared/db/sql_worker_codec.ts';
import type {
  TelemetryDeliveryTask,
  TelemetryDeliveryInput,
  TelemetryWorkerInput,
  TelemetryWorkerResult,
} from './telemetry_worker_types.ts';

/** Register the server-owned telemetry task once; admission is owned by the delivery queue. */
export function createTelemetryWorker(
  manager: WorkerTaskRegistry,
  options: { filename: URL },
): TelemetryDeliveryTask {
  return manager.register('telemetry', {
    filename: options.filename,
    name: 'emitTelemetry',
    inline: async (input: TelemetryDeliveryInput, { signal }) => {
      const { deliverTelemetry } = await import('./deliver_telemetry.ts');
      return deliverTelemetry(input, { signal, fetchImpl: fetch });
    },
    encode: (input: TelemetryDeliveryInput) => {
      const batch =
        'projection' in input.batch
          ? {
              projection: {
                ...input.batch.projection,
                projected:
                  input.batch.projection.projected instanceof Table
                    ? encodeSQLTable(input.batch.projection.projected)
                    : input.batch.projection.projected,
              },
            }
          : input.batch;
      return {
        value: { ...input, batch } satisfies TelemetryWorkerInput,
        transferList: [],
        release: null,
      };
    },
    decode: (output: TelemetryWorkerResult) => output,
    dispatch: null,
    discard: () => {},
  });
}
