import { decodeSQLTable } from '@noemata/frames/shared/db/sql_worker_codec.ts';
import { Table } from '@noemata/table/table.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { isEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { EffectEmitMetricRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { toExportLogsRequest } from './otlp_logs_json.ts';
import { toExportMetricsRequest } from './otlp_metrics_json.ts';
import type { TelemetryDeliveryInput, TelemetryWorkerResult } from './telemetry_worker_types.ts';
import { telemetryInstructions } from './telemetry_instructions.ts';

/**
 * Materializes, encodes, and delivers one batch. The signal bounds each
 * collector request and carries the delivery deadline.
 */
export async function deliverTelemetry(
  input: TelemetryDeliveryInput,
  options: { signal: AbortSignal; fetchImpl: typeof fetch },
): Promise<TelemetryWorkerResult> {
  options.signal.throwIfAborted();
  const batch =
    'projection' in input.batch
      ? {
          projection: {
            ...input.batch.projection,
            children: telemetryInstructions.read(input.batch.projection.instructions),
            projected:
              input.batch.projection.projected instanceof Table
                ? input.batch.projection.projected
                : decodeSQLTable(input.batch.projection.projected),
          },
        }
      : input.batch;
  const materialized = materializeEmitBatch(batch);
  const failures: TelemetryWorkerResult['failures'] = materialized.failures.map((error) => ({
    kind: 'projection',
    message: error.message,
  }));
  const logs = materialized.records.filter(isEmitLogRecord);
  const metrics = materialized.records.filter(
    (record): record is EffectEmitMetricRecord => !isEmitLogRecord(record),
  );
  const exportOptions = {
    defaultResource: input.resourceAttributes,
    scopeVersion: String(input.resourceAttributes?.['service.version'] ?? ''),
  };
  const requests: { path: string; request: unknown }[] = [];
  if (logs.length > 0) {
    requests.push({
      path: 'v1/logs',
      request: toExportLogsRequest(logs, exportOptions, input.trace),
    });
  }
  if (metrics.length > 0) {
    requests.push({ path: 'v1/metrics', request: toExportMetricsRequest(metrics, exportOptions) });
  }
  await Promise.all(
    requests.map(async ({ path, request }) => {
      try {
        const response = await options.fetchImpl(
          new URL(path, input.upstream.endsWith('/') ? input.upstream : `${input.upstream}/`),
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(request),
            signal: options.signal,
          },
        );
        if (!response.ok) {
          failures.push({
            kind: 'delivery',
            message: `Collector rejected emitted events: ${path} HTTP ${response.status}`,
          });
        }
        await response.body?.cancel();
      } catch (error) {
        if (!options.signal.aborted) {
          failures.push({
            kind: 'delivery',
            message: `Failed to deliver emitted events: ${String(error)}`,
          });
        }
      }
    }),
  );
  options.signal.throwIfAborted();
  return { failures };
}
