export const TABLE_NAMES = {
  traces: 'otel_traces',
  logs: 'otel_logs',
  metricsSum: 'otel_metrics_sum',
  metricsGauge: 'otel_metrics_gauge',
  metricsHistogram: 'otel_metrics_histogram',
  metricsExpHistogram: 'otel_metrics_exponential_histogram',
  metricsSummary: 'otel_metrics_summary',
} as const;

export type TableKey = keyof typeof TABLE_NAMES;
