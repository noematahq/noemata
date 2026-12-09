import {
  AggregationTemporality,
  InstrumentType,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';

/**
 * Wrap a metric exporter so observable gauges use delta temporality and every
 * other instrument keeps the exporter's own choice. The metrics SDK spec says
 * an SDK should not export an attribute set that a successful callback did not
 * observe, but the JS SDK re-exports it with its last value under cumulative
 * temporality. OTLP gauges carry no temporality, so delta changes only which
 * sets are exported and each point's start time. Observable counters stay as
 * they are because their temporality changes the exported sums, and
 * synchronous gauges stay cumulative because their callers record them on
 * change and rely on the last value repeating between changes.
 */
export function withDeltaObservableGauges(exporter: PushMetricExporter): PushMetricExporter {
  return {
    export: (metrics, resultCallback) => exporter.export(metrics, resultCallback),
    forceFlush: () => exporter.forceFlush(),
    shutdown: () => exporter.shutdown(),
    ...(exporter.selectAggregation && {
      selectAggregation: exporter.selectAggregation.bind(exporter),
    }),
    selectAggregationTemporality: (instrumentType) =>
      instrumentType === InstrumentType.OBSERVABLE_GAUGE
        ? AggregationTemporality.DELTA
        : (exporter.selectAggregationTemporality?.(instrumentType) ??
          AggregationTemporality.CUMULATIVE),
  };
}
