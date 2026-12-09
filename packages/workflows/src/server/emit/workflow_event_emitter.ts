import type { EmitBatch } from '@noemata/frames/shared/effects/emit_batch.ts';
import { withDeadline } from '@noemata/std/abort.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  activeSpanIds,
  getMeter,
  METER_SCOPE_WORKFLOWS,
  METRIC_WORKFLOW_DELIVERY_DROPPED_BATCHES,
  METRIC_WORKFLOW_DELIVERY_DROPPED_RECORDS,
  METRIC_WORKFLOW_DELIVERY_FAILURES,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_DELIVERY_DROP_REASON,
  ATTR_NOEMATA_DELIVERY_FAILURE_KIND,
} from '@noemata/telemetry/semconv';
import { prepareTelemetryBatch } from './prepare_telemetry_batch.ts';
import { DeliveryQueue } from './delivery_queue.ts';
import type { DeliveryQueueConfig } from './delivery_queue.ts';
import type { TelemetryDeliveryInput, TelemetryDeliveryTask } from './telemetry_worker_types.ts';

export interface WorkflowEventEmitterOptions {
  /** Collector base URL; null drops emission without failing the workflow. */
  upstream: string | null;
  resourceAttributes: Record<string, unknown> | null;
  logger: Logger;
  /** Server-owned delivery lifetime, independent of individual workflows. */
  signal: AbortSignal;
  /** Direct delivery defaults to fetch; useful for embedded hosts. */
  fetchImpl?: typeof fetch;
  /** Per-delivery and shutdown-drain deadline, in milliseconds. Defaults to 10 seconds. */
  deliveryTimeoutMs?: number;
  queue?: DeliveryQueueConfig;
  /** Omit in hosts that execute delivery directly. */
  worker?: TelemetryDeliveryTask;
}

const meter = getMeter(METER_SCOPE_WORKFLOWS);
const droppedBatches = meter.counter(METRIC_WORKFLOW_DELIVERY_DROPPED_BATCHES);
const droppedRecords = meter.counter(METRIC_WORKFLOW_DELIVERY_DROPPED_RECORDS);
const deliveryFailures = meter.counter(METRIC_WORKFLOW_DELIVERY_FAILURES);

export interface WorkflowEventEmitter {
  /** Submit without waiting for queue space, projection, or collector delivery. */
  emit(batch: EmitBatch): void;
  /** Wait for accepted batches to settle. */
  flush(): Promise<void>;
  /** Stop admission and drain within the configured deadline. */
  close(): Promise<void>;
}

/** Queues telemetry batches and bounds each delivery independently of its workflow. */
export function createWorkflowEventEmitter(
  options: WorkflowEventEmitterOptions,
): WorkflowEventEmitter {
  const deliveryTimeoutMs = options.deliveryTimeoutMs ?? 10_000;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime.signal]);
  let closing: Promise<void> | null = null;
  const reportDrop = (count: number, reason: string): void => {
    const attributes = { [ATTR_NOEMATA_DELIVERY_DROP_REASON]: reason };
    droppedBatches.add(1, attributes);
    droppedRecords.add(count, attributes);
    options.logger.warn({ reason, count }, 'Dropping emitted events');
  };
  const queue = new DeliveryQueue<TelemetryDeliveryInput>(options.queue ?? {}, {
    signal,
    deliver: (input) =>
      // A main-thread deadline also interrupts a worker busy in synchronous projection code.
      withDeadline(signal, deliveryTimeoutMs, async (deliverySignal) => {
        const result =
          options.worker === undefined
            ? await (
                await import('./deliver_telemetry.ts')
              ).deliverTelemetry(input, {
                signal: deliverySignal,
                fetchImpl: options.fetchImpl ?? fetch,
              })
            : await options.worker.run(input, { signal: deliverySignal });
        for (const failure of result.failures) {
          deliveryFailures.add(1, { [ATTR_NOEMATA_DELIVERY_FAILURE_KIND]: failure.kind });
          options.logger.warn(
            { kind: failure.kind, ...emissionIdentity(input.batch) },
            failure.message,
          );
        }
      }),
    dropped: (batch, reason) => reportDrop(batch.records, reason),
    failed: (error, batch) => {
      deliveryFailures.add(1, { [ATTR_NOEMATA_DELIVERY_FAILURE_KIND]: 'task' });
      options.logger.warn(
        { error: String(error), ...emissionIdentity(batch.value.batch) },
        'Failed to deliver emitted events to the collector',
      );
    },
  });

  return {
    emit: (batch) => {
      const count =
        'records' in batch
          ? batch.records.length
          : batch.projection.projected.numRows * batch.projection.children.length;
      if (count === 0) {
        return;
      }
      if (signal.aborted || closing !== null) {
        reportDrop(count, 'closed');
        return;
      }
      if (options.upstream === null) {
        reportDrop(count, 'no_collector');
        return;
      }
      try {
        const { batch: encoded, bytes } = prepareTelemetryBatch(
          batch,
          options.worker?.mode ?? 'inline',
        );
        queue.submit({
          value: {
            batch: encoded,
            upstream: options.upstream,
            resourceAttributes: options.resourceAttributes,
            deliveryTimeoutMs,
            trace: activeSpanIds(),
          },
          bytes,
          records: count,
        });
      } catch (error) {
        reportDrop(count, 'encoding');
        options.logger.warn({ error: String(error) }, 'Failed to encode emitted events');
      }
    },
    flush: () => queue.flush(),
    close: () => {
      closing ??= (async () => {
        const timeout = setTimeout(() => lifetime.abort(), deliveryTimeoutMs);
        try {
          await queue.close();
        } finally {
          clearTimeout(timeout);
          lifetime.abort();
        }
      })();
      return closing;
    },
  };
}

function emissionIdentity(batch: TelemetryDeliveryInput['batch']): Record<string, unknown> {
  if ('projection' in batch) {
    const { runId, workflowRef, stepIndex } = batch.projection.identity;
    return { runId, workflowRef, stepIndex };
  }
  // Materialized batches can contain records from several workflows.
  return { runIds: [...new Set(batch.records.map((record) => record.runId))] };
}
