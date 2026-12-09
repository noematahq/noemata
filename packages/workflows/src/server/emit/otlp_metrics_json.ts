import type {
  EffectEmitMetricGaugeRecord,
  EffectEmitMetricHistogramRecord,
  EffectEmitMetricRecord,
  EffectEmitMetricSumRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import { RUNTIME_ATTRIBUTES } from '@noemata/frames-schema/workflows/records/record_names.ts';
import type { OTLPExportOptions } from './otlp_values.ts';
import { groupByResourceAndScope, scopeJSON, toKeyValueList } from './otlp_values.ts';

/** OTLP `AggregationTemporality.DELTA`, used for every metric kind. */
const DELTA = 1;

/**
 * Returns series attributes for one metric data point. These include authored
 * attributes and frame identity. Event ID, run ID, and occurrence are omitted.
 */
function dataPointAttributes(record: EffectEmitMetricRecord): Record<string, unknown> {
  return {
    ...record.attributes,
    ...(record.workflowFrame !== null && {
      [RUNTIME_ATTRIBUTES.workflowFrameId]: record.workflowFrame.frameId,
      [RUNTIME_ATTRIBUTES.workflowRoute]: record.workflowFrame.routeId,
    }),
  };
}

interface MetricGroup {
  signal: EffectEmitMetricRecord['signal'];
  name: string;
  description: string | null;
  unit: string | null;
  records: EffectEmitMetricRecord[];
}

/** Groups metric records by signal, name, description, and unit. */
function metricGroups(records: readonly EffectEmitMetricRecord[]): MetricGroup[] {
  const groups = new Map<string, MetricGroup>();
  for (const record of records) {
    const key = JSON.stringify([record.signal, record.name, record.description, record.unit]);
    const group = groups.get(key) ?? {
      signal: record.signal,
      name: record.name,
      description: record.description,
      unit: record.unit,
      records: [],
    };
    group.records.push(record);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function nano(epochMillis: number): string {
  return String(epochMillis * 1_000_000);
}

function toMetric(group: MetricGroup): Record<string, unknown> {
  const descriptor = {
    name: group.name,
    ...(group.description !== null && { description: group.description }),
    ...(group.unit !== null && { unit: group.unit }),
  };
  if (group.signal === 'metric_sum') {
    return {
      ...descriptor,
      sum: {
        aggregationTemporality: DELTA,
        isMonotonic: true,
        dataPoints: (group.records as EffectEmitMetricSumRecord[]).map((record) => ({
          attributes: toKeyValueList(dataPointAttributes(record)),
          startTimeUnixNano: nano(record.startTimestamp),
          timeUnixNano: nano(record.timestamp),
          asDouble: record.value,
        })),
      },
    };
  }
  if (group.signal === 'metric_gauge') {
    return {
      ...descriptor,
      gauge: {
        dataPoints: (group.records as EffectEmitMetricGaugeRecord[]).map((record) => ({
          attributes: toKeyValueList(dataPointAttributes(record)),
          timeUnixNano: nano(record.timestamp),
          asDouble: record.value,
        })),
      },
    };
  }
  return {
    ...descriptor,
    histogram: {
      aggregationTemporality: DELTA,
      dataPoints: (group.records as EffectEmitMetricHistogramRecord[]).map((record) => ({
        attributes: toKeyValueList(dataPointAttributes(record)),
        startTimeUnixNano: nano(record.startTimestamp),
        timeUnixNano: nano(record.timestamp),
        // uint64 fields travel as strings in OTLP/JSON. No distribution was
        // retained, so every observation sits in the implicit +Inf bucket.
        count: String(record.count),
        sum: record.sum,
        bucketCounts: [String(record.count)],
        explicitBounds: [],
      })),
    },
  };
}

/** Encodes metric records as an OTLP/JSON `ExportMetricsServiceRequest`. */
export function toExportMetricsRequest(
  records: readonly EffectEmitMetricRecord[],
  options: OTLPExportOptions,
): unknown {
  return {
    resourceMetrics: groupByResourceAndScope(records, options.defaultResource).map((entry) => ({
      resource: { attributes: toKeyValueList(entry.resource) },
      scopeMetrics: entry.scopes.map((scope) => ({
        scope: scopeJSON(scope, options.scopeVersion),
        metrics: metricGroups(scope.records).map(toMetric),
      })),
    })),
  };
}
