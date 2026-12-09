import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
/** OTLP transport protocol. */
export type OTLPProtocol = 'grpc' | 'http/protobuf' | 'http/json';

const otlpProtocolSchema = ts.exact<OTLPProtocol>()(
  ts.def('OTLPProtocol', ts.string(['grpc', 'http/protobuf', 'http/json'])),
);

type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

const logLevelSchema = ts.exact<LogLevel>()(
  ts.def('LogLevel', ts.string(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])),
);

/**
 * How the server renders log records on stdout: `pretty` through `pino-pretty`,
 * `json` as pino's newline-delimited JSON. Unset means `pretty` when the process
 * writes to a terminal and `json` otherwise.
 *
 * `pretty` costs a `pino-pretty` worker thread — a second V8 isolate and a
 * 4 MiB `SharedArrayBuffer`, about 14 MB resident on `node:24-slim`.
 */
export type LogFormat = 'pretty' | 'json';

const logFormatSchema = ts.exact<LogFormat>()(ts.def('LogFormat', ts.string(['pretty', 'json'])));

/**
 * What a server deployment is for: `server` serves the app, `runner` runs the
 * workflow scheduler, `viewer` serves a read-only viewer.
 */
export type NoemataRole = 'server' | 'runner' | 'viewer';

const noemataRoleSchema = ts.exact<NoemataRole>()(
  ts.def('NoemataRole', ts.string(['server', 'runner', 'viewer'])),
);

interface TelemetryProfilingConfig {
  enabled?: boolean;
}

const telemetryProfilingConfigSchema = ts.exact<TelemetryProfilingConfig>()(
  ts.def(
    'TelemetryProfilingConfig',
    ts.object(
      {
        enabled: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

interface TelemetryCollectorConfig {
  /** OTLP endpoint URLs (scheme://host:port). */
  hosts?: string | string[];
  /** OTLP transport protocol. Default: 'http/protobuf'. */
  protocol?: OTLPProtocol;
}

const telemetryCollectorConfigSchema = ts.exact<TelemetryCollectorConfig>()(
  ts.def(
    'TelemetryCollectorConfig',
    ts.object(
      {
        hosts: ts.oneOf([ts.string(), ts.array(ts.string())]),
        protocol: otlpProtocolSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

interface TelemetryMetricsConfig {
  enabled?: boolean;
  export_interval_millis?: number;
  /** Opts into query cache, parser and template diagnostics, including parse phase timings. Default: false. */
  query_preparation?: boolean;
}

const telemetryMetricsConfigSchema = ts.exact<TelemetryMetricsConfig>()(
  ts.def(
    'TelemetryMetricsConfig',
    ts.object(
      {
        enabled: ts.boolean(),
        export_interval_millis: ts.number(),
        query_preparation: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 *
 * Processor tuning shared by trace and log batch processors.
 */
interface TelemetryBatchProcessorConfig {
  max_queue_size?: number;
  max_export_batch_size?: number;
  scheduled_delay_millis?: number;
  export_timeout_millis?: number;
}

const telemetryBatchProcessorConfigSchema = ts.exact<TelemetryBatchProcessorConfig>()(
  ts.def(
    'TelemetryBatchProcessorConfig',
    ts.object(
      {
        max_queue_size: ts.number(),
        max_export_batch_size: ts.number(),
        scheduled_delay_millis: ts.number(),
        export_timeout_millis: ts.number(),
      },
      { additionalProperties: false },
    ),
  ),
);

interface TelemetryLoggingConfig {
  enabled?: boolean;
  level?: LogLevel;
  /** Server only; the browser has no stdout to render to. */
  format?: LogFormat;
  processor?: TelemetryBatchProcessorConfig;
}

const telemetryLoggingConfigSchema = ts.exact<TelemetryLoggingConfig>()(
  ts.def(
    'TelemetryLoggingConfig',
    ts.object(
      {
        enabled: ts.boolean(),
        level: logLevelSchema,
        format: logFormatSchema,
        processor: telemetryBatchProcessorConfigSchema,
      },
      { additionalProperties: false },
    ),
  ),
);
/**
 * Sampler config using external variants for clear, self-documenting YAML.
 */
export type TelemetrySamplerConfig =
  | { always_on: Record<string, never> }
  | { always_off: Record<string, never> }
  | { trace_id_ratio: { ratio: number } }
  | { parent_based: { root: TelemetrySamplerConfig } };

// Recursive: needs `Definition<T>` annotation as a forward type for
// `ts.lazy(() => telemetrySamplerConfigSchema)`. Also, the empty-object
// branches (`ts.object({}, { additionalProperties: false })`) infer as
// `{}` rather than `Record<string, never>`, so `ts.exact` would reject —
// the structural `Definition<T>` invariance suffices here.
const telemetrySamplerConfigSchema: Definition<TelemetrySamplerConfig> = ts.def(
  'TelemetrySamplerConfig',
  ts.oneOf([
    ts.robject({ always_on: ts.object({}, { additionalProperties: false }) }),
    ts.robject({ always_off: ts.object({}, { additionalProperties: false }) }),
    ts.robject({
      trace_id_ratio: ts.robject({ ratio: ts.number() }, { additionalProperties: false }),
    }),
    ts.robject({
      parent_based: ts.robject(
        { root: ts.lazy(() => telemetrySamplerConfigSchema) },
        { additionalProperties: false },
      ),
    }),
  ]),
);

/**
 * How database statements are captured on spans. Mirrors the knobs
 * other OTel database instrumentations expose.
 */
type StatementCaptureMode = 'parameterized' | 'full' | 'none';

const statementCaptureModeSchema = ts.exact<StatementCaptureMode>()(
  ts.def('StatementCaptureMode', ts.string(['parameterized', 'full', 'none'])),
);

interface TelemetryStatementConfig {
  /**
   * Statement capture mode. `parameterized` (default) keeps bound
   * parameters as placeholders; `full` inlines values; `none` omits the
   * statement text entirely.
   */
  mode?: StatementCaptureMode;
  /** Maximum captured statement length, in characters. Default: 2048. */
  max_length?: number;
}

const telemetryStatementConfigSchema = ts.exact<TelemetryStatementConfig>()(
  ts.def(
    'TelemetryStatementConfig',
    ts.object(
      {
        mode: statementCaptureModeSchema,
        max_length: ts.number(),
      },
      { additionalProperties: false },
    ),
  ),
);

interface TelemetryTracingConfig {
  enabled?: boolean;
  sampler?: TelemetrySamplerConfig;
  processor?: TelemetryBatchProcessorConfig;
  statement?: TelemetryStatementConfig;
}

const telemetryTracingConfigSchema = ts.exact<TelemetryTracingConfig>()(
  ts.def(
    'TelemetryTracingConfig',
    ts.object(
      {
        enabled: ts.boolean(),
        sampler: telemetrySamplerConfigSchema,
        processor: telemetryBatchProcessorConfigSchema,
        statement: telemetryStatementConfigSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

export interface TelemetryConfig {
  enabled?: boolean;
  collector?: TelemetryCollectorConfig;
  tracing?: TelemetryTracingConfig;
  logging?: TelemetryLoggingConfig;
  metrics?: TelemetryMetricsConfig;
  profiling?: TelemetryProfilingConfig;
  /** Emitted as the semconv `service.version` resource attribute. */
  service_version?: string;
  /** Git commit SHA stamped at build time; emitted as `noemata.build.id`. */
  build_id?: string;
  /**
   * Emitted as the semconv `deployment.environment.name` resource attribute
   * (e.g. `production`, `development`). Flat (not `deployment_environment`) so
   * the `NOEMATA_TELEMETRY_ENVIRONMENT` env override maps onto it.
   */
  environment?: string;
  /**
   * Emitted on the server resource as `noemata.role`. The app server defaults
   * it to `server`; browser resources never carry it.
   */
  role?: NoemataRole;
  attributes?: Record<string, unknown>;
  browser?: TelemetryConfig;
  server?: TelemetryConfig;
}

// Recursive: needs `Definition<T>` annotation as a forward type for
// `ts.lazy(() => telemetryConfigSchema)`. `attributes: ts.any()` infers
// as `unknown` rather than the declared `Record<string, unknown>`, so
// `ts.exact` would reject — the structural `Definition<T>` invariance
// suffices here.
export const telemetryConfigSchema: Definition<TelemetryConfig> = ts.def(
  'TelemetryConfig',
  ts.object(
    {
      enabled: ts.boolean(),
      collector: telemetryCollectorConfigSchema,
      tracing: telemetryTracingConfigSchema,
      logging: telemetryLoggingConfigSchema,
      metrics: telemetryMetricsConfigSchema,
      profiling: telemetryProfilingConfigSchema,
      service_version: ts.string(),
      build_id: ts.string(),
      environment: ts.string(),
      role: noemataRoleSchema,
      attributes: ts.any(),
      browser: ts.lazy(() => telemetryConfigSchema),
      server: ts.lazy(() => telemetryConfigSchema),
    },
    { additionalProperties: false },
  ),
);
