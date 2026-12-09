export type { OTLPTarget } from './otlp.ts';

export type { TelemetryConfig } from './config/telemetry_config.ts';

export { telemetryConfigSchema } from './config/telemetry_config.ts';

export { defaultTelemetryConfig } from './config/default_telemetry_config.ts';

export { mergeTelemetryConfig } from './config/merge_telemetry_config.ts';
export { parseHosts } from './config/parse_hosts.ts';

export { SpanKind, SpanStatusCode } from '@opentelemetry/api';
export type { Span, Attributes } from '@opentelemetry/api';

export {
  TelemetryCapture,
  type CapturedSpan,
  type CapturedLog,
} from './capture/telemetry_capture.ts';

export {
  withActiveSpan,
  recordException,
  withNodeTelemetryContext,
  activeNodeTelemetryContext,
  inNodeTelemetryContext,
  NodeContextSpanProcessor,
  type NodeTelemetryContext,
  type SemanticStatementCapture,
  startSpan,
  activeSpanIds,
  addSpanAttributes,
  formatStatement,
  formatParameters,
  captureStatement,
  captureJSON,
  capturesStatements,
  setStatementPolicy,
  CAPTURED_SQL_MAX_LENGTH,
  PARAMETERS_MAX_LENGTH,
  extractDbOperation,
  truncate,
  withRunTelemetryContext,
  withComponentContext,
  withWorkflowContext,
  activeComponent,
  dbLogComment,
  relayedAttribution,
  type DBStatementAttribution,
  STATEMENT_IDENTITY_FIELDS,
  type StatementIdentity,
  dbStatementTags,
  type DBStatementTags,
  errorTypeOf,
  suppressOutgoingRequestSpans,
} from './tracing/index.ts';

export { registerTelemetryCapture, isTelemetryRecording } from './capture/late_binding.ts';

export {
  getMeter,
  resetMeterCache,
  type CounterInstrument,
  type HistogramInstrument,
  type GaugeInstrument,
  type UpDownCounterInstrument,
  METER_SCOPE_DB,
  METER_SCOPE_BROWSER,
  METER_SCOPE_FRAMES,
  METER_SCOPE_WORKERS,
  METER_SCOPE_WORKFLOWS,
  METER_SCOPE_RUNTIME,
  METRIC_WORKFLOW_DELIVERY_DROPPED_BATCHES,
  METRIC_WORKFLOW_DELIVERY_DROPPED_RECORDS,
  METRIC_WORKFLOW_DELIVERY_FAILURES,
  METRIC_WORKER_TASK_DURATION,
  METRIC_WORKER_TASKS_PENDING,
  METRIC_WORKER_THREADS,
  METRIC_WORKER_QUEUE_PENDING,
  METER_SCOPE_SHARED_MEMORY,
  METRIC_SHARED_MEMORY_BYTES,
  METRIC_SHARED_MEMORY_BLOCKS,
  METRIC_SHARED_MEMORY_EVICTIONS,
  METRIC_SHARED_MEMORY_SPILLED,
  METRIC_SHARED_MEMORY_WAITS,
  METRIC_SHARED_MEMORY_WAIT_DURATION,
  METRIC_SHARED_MEMORY_COPIED,
  METRIC_DB_QUERY_PLAN_COUNT,
  METRIC_QUERY_WORK_DURATION,
  METRIC_QUERY_WORK_CPU_TIME,
  METRIC_DB_IN_MEMORY_DURATION,
  METRIC_DB_CLIENT_QUEUE_DURATION,
  METRIC_DB_CLIENT_QUEUE_PENDING,
  METRIC_DB_CLIENT_REQUESTS_IN_FLIGHT,
  METRIC_DB_CACHE_ENTRIES,
  METRIC_DB_CACHE_BYTES,
  METRIC_HTTP_CLIENT_SOCKET_WAIT,
  METRIC_BROWSER_NAVIGATION,
  METRIC_FRAME_RENDER_DURATION,
  METRIC_AUTOCOMPLETE_DURATION,
  METRIC_FS_OPERATION_DURATION,
  METRIC_FS_BYTES,
  METRIC_SCHEDULER_TICKS,
  METRIC_SCHEDULER_TICK_DURATION,
  METRIC_SCHEDULER_RUNS_INFLIGHT,
  METRIC_SCHEDULER_RUNS_PENDING,
  METRIC_SCHEDULER_CAPACITY,
  METRIC_SCHEDULER_LEASES_HELD,
  METRIC_WORKFLOW_RUN_DURATION,
  METRIC_THREAD_CPU_TIME,
  METRIC_THREAD_HEAP_USED,
  METRIC_THREAD_HEAP_LIMIT,
  METRIC_THREAD_MEMORY_ARRAY_BUFFERS,
  METRIC_THREAD_MEMORY_EXTERNAL,
  SECONDS_BUCKET_BOUNDARIES,
  dbClientMetrics,
  dbClientMetricAttributes,
  recordDBServerSummary,
  withDeltaObservableGauges,
  type DBServerSummary,
} from './metrics/index.ts';

export { measureQueryWork, measureQueryParse } from './metrics/query_work.ts';
export {
  enableQueryPreparationMetrics,
  observeQueryCache,
  recordQueryCacheLookup,
  recordQueryTemplate,
  type QueryCacheName,
} from './metrics/query_preparation.ts';
