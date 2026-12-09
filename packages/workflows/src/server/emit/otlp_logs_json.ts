import type { EffectEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import { RUNTIME_ATTRIBUTES } from '@noemata/frames-schema/workflows/records/record_names.ts';
import type { OTLPExportOptions } from './otlp_values.ts';
import { groupByResourceAndScope, scopeJSON, toAnyValue, toKeyValueList } from './otlp_values.ts';

/** Trace and span IDs for the run's active context. */
export interface LogTraceContext {
  traceId: string;
  spanId: string;
}

/** OTel severity numbers for the authored severities (spec table 5/9/13/17). */
const EMIT_SEVERITY_NUMBER = {
  debug: 5,
  info: 9,
  warn: 13,
  error: 17,
} as const;

/** Returns authored log attributes with the event ID, run ID, occurrence, and frame identity. */
function emitRecordAttributes(record: EffectEmitLogRecord): Record<string, unknown> {
  return {
    ...record.attributes,
    [RUNTIME_ATTRIBUTES.eventId]: record.eventId,
    [RUNTIME_ATTRIBUTES.runId]: record.runId,
    ...(record.occurrence !== null && { [RUNTIME_ATTRIBUTES.occurrence]: record.occurrence }),
    ...(record.workflowFrame !== null && {
      [RUNTIME_ATTRIBUTES.workflowFrameId]: record.workflowFrame.frameId,
      [RUNTIME_ATTRIBUTES.workflowRoute]: record.workflowFrame.routeId,
    }),
  };
}

/** Encodes log records as an OTLP/JSON `ExportLogsServiceRequest`. */
export function toExportLogsRequest(
  records: readonly EffectEmitLogRecord[],
  options: OTLPExportOptions,
  trace: LogTraceContext | null,
): unknown {
  const observed = String(Date.now() * 1_000_000);
  return {
    resourceLogs: groupByResourceAndScope(records, options.defaultResource).map((entry) => ({
      resource: { attributes: toKeyValueList(entry.resource) },
      scopeLogs: entry.scopes.map((scope) => ({
        scope: scopeJSON(scope, options.scopeVersion),
        logRecords: scope.records.map((record) => {
          const body = toAnyValue(record.body);
          return {
            timeUnixNano: String(record.timestamp * 1_000_000),
            observedTimeUnixNano: observed,
            severityNumber: EMIT_SEVERITY_NUMBER[record.severity],
            severityText: record.severity.toUpperCase(),
            eventName: record.eventName,
            ...(trace !== null && { traceId: trace.traceId, spanId: trace.spanId }),
            ...(body !== null && { body }),
            attributes: toKeyValueList(emitRecordAttributes(record)),
          };
        }),
      })),
    })),
  };
}
