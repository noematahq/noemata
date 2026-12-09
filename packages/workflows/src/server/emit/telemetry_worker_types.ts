import type { EmitProjection } from '@noemata/frames/shared/effects/emit_batch.ts';
import type { Table } from '@noemata/table/table.ts';
import type { EffectEmitRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { SQLWireTable } from '@noemata/frames/shared/db/sql_worker_types.ts';
import type { WorkerTask } from '@noemata/workers/worker_pool_types.ts';
import type { activeSpanIds } from '@noemata/telemetry';
import type { TelemetryInstructionsHandle } from './telemetry_instructions.ts';

export type TelemetryDeliveryTask = WorkerTask<TelemetryDeliveryInput, TelemetryWorkerResult>;

/** Inline delivery retains tables; threaded delivery publishes immutable buffers at admission. */
export type TelemetryDeliveryInput = Omit<TelemetryWorkerInput, 'batch'> & {
  batch: TelemetryBatch<Table | SQLWireTable>;
};

type TelemetryBatch<Projected = SQLWireTable> =
  | { records: EffectEmitRecord[] }
  | {
      projection: Omit<EmitProjection, 'projected' | 'children'> & {
        instructions: TelemetryInstructionsHandle;
        projected: Projected;
      };
    };

export interface TelemetryWorkerInput {
  batch: TelemetryBatch;
  upstream: string;
  resourceAttributes: Record<string, unknown> | null;
  deliveryTimeoutMs: number;
  trace: ReturnType<typeof activeSpanIds>;
}

export interface TelemetryWorkerResult {
  failures: { kind: 'projection' | 'delivery'; message: string }[];
}
