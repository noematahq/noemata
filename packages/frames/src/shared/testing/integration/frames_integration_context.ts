import type { DBEngine } from '../../db/db_engine.ts';

/**
 * Logical telemetry table the suite knows how to query. Mirrors the OTLP
 * table set produced by Mimesis. A {@link IntegrationDataset} maps each key to
 * a concrete, dialect-qualified table name via {@link IntegrationDataset.tableName}.
 */
export type TelemetryTableKey =
  | 'traces'
  | 'logs'
  | 'metricsSum'
  | 'metricsGauge'
  | 'metricsHistogram'
  | 'metricsExpHistogram'
  | 'metricsSummary';

export type SyntheticSpanKind = 'server' | 'client' | 'internal' | 'producer' | 'consumer';

export type SyntheticSpanStatus = 'ok' | 'error' | 'unset';

/**
 * A dialect-neutral description of a single trace span. The suite authors
 * datasets purely in terms of these records; each database realizes them into
 * its own storage (the ClickHouse database feeds them through Mimesis into the
 * OTLP `otel_traces` schema). Keeping the source records explicit is what makes
 * the differential assertions exact — expected output is recomputed in plain
 * JS from the same records that were ingested.
 */
export interface SyntheticSpan {
  service: string;
  name: string;
  kind: SyntheticSpanKind;
  /** Span start, unix milliseconds. */
  startMs: number;
  /** Span duration, milliseconds. Stored as nanoseconds in OTLP. */
  durationMs: number;
  status: SyntheticSpanStatus;
  /** Optional span attributes (string values only, to match the OTLP map). */
  attributes?: Record<string, string>;
  /**
   * Child spans of this span. They inherit the same trace id and are linked via
   * `ParentSpanId`, so a span tree models a real distributed trace.
   */
  children?: SyntheticSpan[];
}

export type SyntheticLogSeverity = 'TRACE' | 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

/** A dialect-neutral log record (OTLP `otel_logs`). */
export interface SyntheticLog {
  service: string;
  severity: SyntheticLogSeverity;
  body: string;
  /** Log timestamp, unix milliseconds. */
  timestampMs: number;
  /** Optional log attributes (string values only). */
  attributes?: Record<string, string>;
  /** Optional top-level OTLP `EventName` (event records, workflow records). */
  eventName?: string;
  /**
   * Instrumentation scope; defaults to the suite's own. Workflow-record
   * suites set it to carry the `noemata.workflows` scope and its rule
   * identity attributes.
   */
  scope?: { name: string; version?: string; attributes?: Record<string, string> };
  /** Extra resource attributes beside the service name. */
  resourceAttributes?: Record<string, string>;
}

/** Fields shared by every metric data point, independent of instrument family. */
interface SyntheticMetricBase {
  service: string;
  metric: string;
  /** Data-point timestamp, unix milliseconds. */
  timestampMs: number;
  /**
   * When the series this point belongs to began accumulating, unix
   * milliseconds (OTLP `StartTimeUnix`). Omitted, it equals the point's own
   * time — which is what an emitter sends for a series it has just started,
   * and what makes a cumulative counter credit that point in full.
   *
   * A cumulative counter reads it twice: to credit a series born inside the
   * window, and to split the series where it changes so a reset opens a new
   * accumulation instead of clamping to zero.
   */
  startTimeMs?: number;
  unit?: string;
  /** Optional data-point attributes (string values only). */
  attributes?: Record<string, string>;
  /**
   * Instrumentation scope; defaults to the suite's own. Workflow-record
   * suites set it to carry the `noemata.workflows` scope and its rule
   * identity attributes.
   */
  scope?: { name: string; version?: string; attributes?: Record<string, string> };
}

/** A pre-computed (quantile, value) pair for a {@link SyntheticMetricPoint} summary. */
export interface SyntheticQuantile {
  /** Quantile in [0, 1] (e.g. `0.95`). */
  quantile: number;
  value: number;
}

/**
 * A dialect-neutral metric data point. `kind` discriminates the payload,
 * mirroring the distinct OTLP metric tables (`otel_metrics_sum`, `_gauge`,
 * `_histogram`, `_exponential_histogram`, `_summary`). The suite recomputes expected
 * aggregates (count, sum, …) from these neutral fields, so each database is
 * verified against the values it derived from the same source.
 */
export type SyntheticMetricPoint =
  | (SyntheticMetricBase & {
      kind: 'sum' | 'gauge';
      value: number;
    })
  | (SyntheticMetricBase & {
      kind: 'histogram';
      /** Explicit bucket boundaries, strictly ascending. */
      bounds: number[];
      /** Raw observations; the database buckets them and derives count/sum/min/max. */
      observations: number[];
    })
  | (SyntheticMetricBase & {
      kind: 'summary';
      count: number;
      sum: number;
      quantiles: SyntheticQuantile[];
    })
  | (SyntheticMetricBase & {
      kind: 'expHistogram';
      /** Resolution exponent; bucket `i` covers `(base^i, base^(i+1)]`, `base = 2^(2^-scale)`. */
      scale: number;
      count: number;
      sum: number;
      /** Observations at exactly zero (their own bucket). */
      zeroCount: number;
      /** Index of the first populated positive bucket. */
      positiveOffset: number;
      /** Positive bucket counts from `positiveOffset` upward. */
      positiveBucketCounts: number[];
      min: number;
      max: number;
    });

/**
 * A dialect-neutral, deterministic, multi-signal dataset. `spans` is always
 * present (possibly empty); `logs` and `metrics` are optional so databases and
 * tests can opt in.
 */
export interface TelemetryDataset {
  spans: SyntheticSpan[];
  logs?: SyntheticLog[];
  metrics?: SyntheticMetricPoint[];
}

/**
 * Database-declared rendering of OTLP storage conventions. A dialect stores the
 * same neutral telemetry differently — status as title-case, a proto name, or
 * an enum int; duration in nanoseconds, micros, or an interval type. The suite
 * consults these so a database that faithfully stores OTLP *its own way* is
 * verified against its own representation rather than ClickHouse's, and so the
 * SQL it generates (`WHERE StatusCode = …`) uses the right literal.
 */
export interface TelemetryConventions {
  /** Stored `StatusCode` value for a neutral status (e.g. 'error' → 'Error'). */
  statusCode(status: SyntheticSpanStatus): string;
  /** Stored `SpanKind` value for a neutral kind (e.g. 'server' → 'Server'). */
  spanKind(kind: SyntheticSpanKind): string;
  /** Stored `Duration` value for a duration given in milliseconds. */
  durationValue(durationMs: number): number;
  /** Stored `SeverityText` value for a neutral log severity (e.g. 'INFO'). */
  logSeverity(severity: SyntheticLogSeverity): string;
}

/**
 * An isolated, initially-empty data scope (its own tables). Tests create one
 * per scenario so "no data", "partial data", and "live updates" never bleed
 * into each other. {@link ingest} appends, so calling it repeatedly simulates
 * data arriving over time.
 */
export interface IntegrationDataset {
  /**
   * Resolve a logical OTLP table into an identifier the engine can query
   * unambiguously for this dataset. How isolation between datasets is achieved
   * (a separate database, schema, table prefix, attached file, …) is the
   * database's choice — the suite treats the returned name opaquely and just
   * interpolates it into queries.
   */
  tableName(key: TelemetryTableKey): string;

  /**
   * Append a neutral dataset to this scope's tables. The returned promise MUST
   * resolve only once the data is durably read-after-write queryable: the suite
   * ingests and then immediately queries, so a database with buffered/async
   * ingest must flush and confirm visibility before resolving. Calling it more
   * than once appends (used to simulate data arriving over time).
   */
  ingest(dataset: TelemetryDataset): Promise<void>;

  /** Drop this scope's tables. */
  dispose(): Promise<void>;
}

/**
 * The per-database handle the suite drives. A concrete database (e.g. an
 * in-process chDB ClickHouse) provides a connection-level {@link DBEngine} and
 * a factory for isolated datasets.
 *
 * The suite owns everything above the engine: it authors frame definitions
 * (view + page), builds {@link import('../../db/frame_runtime.ts').FrameRuntime}s
 * and the block runtime `Engine`, renders pages, drives interactions, and reads
 * results back — all generically, so any dialect that satisfies this contract
 * gets the same coverage. This is the milestone a DuckDB or Apache Doris
 * implementation must clear.
 *
 * Query caching is intentionally out of scope: the suite never re-runs an
 * identical query expecting different data (live updates advance the time
 * range, producing a fresh query), so caching cannot affect outcomes.
 */
export interface FramesIntegrationContext {
  /** Connection-level engine, shared across datasets. */
  readonly engine: DBEngine;

  /** How this database stores OTLP status/kind/duration. */
  readonly conventions: TelemetryConventions;

  /** Create a fresh, isolated, empty dataset. */
  createDataset(): Promise<IntegrationDataset>;

  /** Close the connection and release database resources. */
  dispose(): Promise<void>;
}

/**
 * Options for {@link runFramesIntegrationTests}.
 */
export interface FramesIntegrationSuiteOptions {
  /** Produce a fresh, ready-to-use database. Called once in `beforeAll`. */
  create(): Promise<FramesIntegrationContext>;

  /** Optional label appended to the top-level describe (e.g. the database name). */
  dbName?: string;
}
