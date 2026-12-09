import type {
  SyntheticLog,
  SyntheticLogSeverity,
  SyntheticMetricPoint,
  SyntheticQuantile,
  SyntheticSpan,
  SyntheticSpanKind,
  SyntheticSpanStatus,
  TelemetryDataset,
} from '../frames_integration_context.ts';
import { MINUTE_MS, WINDOW_START_MS } from './clock.ts';

interface ServiceSpec {
  service: string;
  kind: SyntheticSpanKind;
  /** Span names cycled across the generated spans. */
  names: string[];
  /** One duration (ms) per span; the count of spans equals this length. */
  durationsMs: number[];
  /** First span offset from the window start (ms). */
  offsetMs: number;
  /** Spacing between consecutive spans (ms). */
  stepMs: number;
  /** Every Nth span (1-based) is marked `error`; 0 disables errors. */
  errorEvery: number;
  /** Static attributes attached to every span of this service. */
  attributes?: Record<string, string>;
}

/**
 * The canonical service specs. Durations are chosen so per-service
 * aggregates are clean integers, but tests never hardcode them — the
 * reference helpers recompute everything from the generated spans.
 *
 * - `web`  12 spans, 100..210ms step 10, every 4th span errors
 * - `api`   8 spans,  50..120ms step 10, no errors
 * - `db`    5 spans,   5.. 25ms step  5, no errors
 *
 * All spans land in the first half of the window so the second half stays
 * empty for gap-fill coverage.
 */
const SERVICE_SPECS: ServiceSpec[] = [
  {
    service: 'web',
    kind: 'server',
    names: ['GET /', 'GET /users', 'POST /orders'],
    durationsMs: [100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210],
    offsetMs: 0,
    stepMs: 2 * MINUTE_MS,
    errorEvery: 4,
    attributes: { 'deployment.environment': 'production' },
  },
  {
    service: 'api',
    kind: 'server',
    names: ['handle'],
    durationsMs: [50, 60, 70, 80, 90, 100, 110, 120],
    offsetMs: MINUTE_MS,
    stepMs: 3 * MINUTE_MS,
    errorEvery: 0,
    attributes: { 'deployment.environment': 'production' },
  },
  {
    service: 'db',
    kind: 'client',
    names: ['SELECT', 'INSERT'],
    durationsMs: [5, 10, 15, 20, 25],
    offsetMs: 30 * 1000,
    stepMs: 5 * MINUTE_MS,
    errorEvery: 0,
    attributes: { 'db.system': 'postgresql' },
  },
];

function buildServiceSpans(spec: ServiceSpec): SyntheticSpan[] {
  return spec.durationsMs.map((durationMs, index): SyntheticSpan => {
    const status: SyntheticSpanStatus =
      spec.errorEvery > 0 && (index + 1) % spec.errorEvery === 0 ? 'error' : 'ok';
    return {
      service: spec.service,
      name: spec.names[index % spec.names.length],
      kind: spec.kind,
      startMs: WINDOW_START_MS + spec.offsetMs + index * spec.stepMs,
      durationMs,
      status,
      ...(spec.attributes ? { attributes: spec.attributes } : {}),
    };
  });
}

interface LogSpec {
  service: string;
  severity: SyntheticLogSeverity;
  body: string;
  count: number;
}

/**
 * Canonical log specs. Severity distribution is deterministic so tests can
 * recompute counts: INFO 7, WARN 1, ERROR 1 (9 logs total).
 */
const LOG_SPECS: LogSpec[] = [
  { service: 'web', severity: 'INFO', body: 'request handled', count: 3 },
  { service: 'web', severity: 'ERROR', body: 'request failed', count: 1 },
  { service: 'api', severity: 'INFO', body: 'ok', count: 2 },
  { service: 'api', severity: 'WARN', body: 'slow upstream', count: 1 },
  { service: 'db', severity: 'INFO', body: 'query executed', count: 2 },
];

function buildLogs(): SyntheticLog[] {
  let index = 0;
  return LOG_SPECS.flatMap((spec) =>
    Array.from({ length: spec.count }, (): SyntheticLog => ({
      service: spec.service,
      severity: spec.severity,
      body: spec.body,
      timestampMs: WINDOW_START_MS + index++ * MINUTE_MS,
      attributes: { 'deployment.environment': 'production' },
    })),
  );
}

/** Name of the canonical cumulative counter, and of the gauge read as a level. */
export const COUNTER_METRIC = 'requests.total';
export const GAUGE_METRIC = 'memory.used';

/** Minutes between consecutive samples of one metric series. */
const METRIC_STEP_MINUTES = 2;

/**
 * How far before the window every series began accumulating. A counter born
 * inside the window is credited its whole value, so a lead keeps the expected
 * readings a function of the steps alone — the born-in-window rule has its own
 * coverage rather than being folded into every number here.
 */
const METRIC_ACCUMULATION_LEAD_MINUTES = 10;

interface ValueSeriesSpec {
  service: string;
  metric: string;
  kind: 'sum' | 'gauge';
  unit: string;
  /** Data-point attributes — one service may emit several series of one metric. */
  attributes: Record<string, string>;
  /** Minutes from the window start to this series' first sample. */
  offsetMinutes: number;
  /** Sample values, one every {@link METRIC_STEP_MINUTES} from `offsetMinutes`. */
  values: number[];
}

/**
 * Scalar metric series: a monotonic `requests.total` counter and a
 * `memory.used` gauge, several samples each so a reading over them is a fold
 * across samples rather than a lookup.
 *
 * `web` emits `requests.total` on two routes with different lifetimes. That is
 * the shape a group-wide rate gets wrong — `/b` lives for one interval, so
 * dividing its rise by the group's whole span reads it low — and the reason the
 * fixture has attributes at all.
 */
const VALUE_METRIC_SPECS: ValueSeriesSpec[] = [
  {
    service: 'web',
    metric: COUNTER_METRIC,
    kind: 'sum',
    unit: '1',
    attributes: { route: '/a' },
    offsetMinutes: 0,
    values: [100, 150, 250, 400],
  },
  {
    service: 'web',
    metric: COUNTER_METRIC,
    kind: 'sum',
    unit: '1',
    attributes: { route: '/b' },
    offsetMinutes: 0,
    values: [10, 40],
  },
  {
    service: 'api',
    metric: COUNTER_METRIC,
    kind: 'sum',
    unit: '1',
    attributes: { route: '/a' },
    offsetMinutes: 0,
    values: [50, 70, 90, 110],
  },
  {
    service: 'db',
    metric: COUNTER_METRIC,
    kind: 'sum',
    unit: '1',
    attributes: { route: '/a' },
    offsetMinutes: 0,
    values: [10, 20, 30],
  },
  {
    service: 'web',
    metric: GAUGE_METRIC,
    kind: 'gauge',
    unit: 'By',
    attributes: {},
    offsetMinutes: 0,
    values: [500, 512, 520],
  },
  {
    service: 'api',
    metric: GAUGE_METRIC,
    kind: 'gauge',
    unit: 'By',
    attributes: {},
    offsetMinutes: 0,
    values: [250, 256, 260],
  },
  {
    service: 'db',
    metric: GAUGE_METRIC,
    kind: 'gauge',
    unit: 'By',
    attributes: {},
    offsetMinutes: 0,
    values: [100, 128],
  },
];

/** One canonical metric series, in time order — what a measure folds over. */
export interface MetricSeries {
  service: string;
  metric: string;
  attributes: Record<string, string>;
  samples: { timestampMs: number; value: number }[];
}

/**
 * The canonical series of one scalar metric. Tests recompute a measure's
 * expected reading from these rather than hardcoding it, so the fixture and the
 * expectation can never drift apart.
 */
export function canonicalMetricSeries(metric: string): MetricSeries[] {
  return VALUE_METRIC_SPECS.filter((spec) => spec.metric === metric).map((spec) => ({
    service: spec.service,
    metric: spec.metric,
    attributes: spec.attributes,
    samples: spec.values.map((value, index) => ({
      timestampMs: sampleTime(spec, index),
      value,
    })),
  }));
}

function sampleTime(spec: ValueSeriesSpec, index: number): number {
  return WINDOW_START_MS + (spec.offsetMinutes + index * METRIC_STEP_MINUTES) * MINUTE_MS;
}

/** Name and explicit bounds for the canonical `request.duration` histogram (ms). */
export const HISTOGRAM_METRIC = 'request.duration';
const HISTOGRAM_BOUNDS = [10, 50, 100, 500];

interface HistogramMetricSpec {
  service: string;
  /** Raw observations; count = length, sum = Σ. */
  observations: number[];
}

/** Histogram specs per service — observations chosen so count/sum are clean. */
const HISTOGRAM_METRIC_SPECS: HistogramMetricSpec[] = [
  { service: 'web', observations: [5, 25, 75, 200] },
  { service: 'api', observations: [15, 60] },
  { service: 'db', observations: [8] },
];

/** Name for the canonical pre-aggregated `request.latency` summary (ms). */
export const SUMMARY_METRIC = 'request.latency';

interface SummaryMetricSpec {
  service: string;
  count: number;
  sum: number;
  quantiles: SyntheticQuantile[];
}

/** Summary specs per service — pre-computed count/sum and a quantile ladder. */
const SUMMARY_METRIC_SPECS: SummaryMetricSpec[] = [
  {
    service: 'web',
    count: 100,
    sum: 5000,
    quantiles: [
      { quantile: 0.5, value: 40 },
      { quantile: 0.95, value: 120 },
      { quantile: 0.99, value: 200 },
    ],
  },
  {
    service: 'api',
    count: 50,
    sum: 2000,
    quantiles: [
      { quantile: 0.5, value: 30 },
      { quantile: 0.95, value: 90 },
    ],
  },
  { service: 'db', count: 10, sum: 200, quantiles: [{ quantile: 0.5, value: 15 }] },
];

/** Name for the canonical exponential-histogram `payload.bytes` (By). */
export const EXP_HISTOGRAM_METRIC = 'payload.bytes';

interface ExpHistogramMetricSpec {
  service: string;
  scale: number;
  count: number;
  sum: number;
  zeroCount: number;
  positiveOffset: number;
  positiveBucketCounts: number[];
  min: number;
  max: number;
}

/**
 * Exponential-histogram specs per service. `count` equals
 * `zeroCount + Σ positiveBucketCounts`, so the stored Count is internally
 * consistent with the bucket layout.
 */
const EXP_HISTOGRAM_METRIC_SPECS: ExpHistogramMetricSpec[] = [
  {
    service: 'web',
    scale: 2,
    count: 20,
    sum: 4096,
    zeroCount: 0,
    positiveOffset: 4,
    positiveBucketCounts: [5, 10, 5],
    min: 2,
    max: 512,
  },
  {
    service: 'api',
    scale: 2,
    count: 12,
    sum: 1024,
    zeroCount: 1,
    positiveOffset: 2,
    positiveBucketCounts: [4, 7],
    min: 1,
    max: 256,
  },
  {
    service: 'db',
    scale: 2,
    count: 5,
    sum: 128,
    zeroCount: 0,
    positiveOffset: 0,
    positiveBucketCounts: [2, 3],
    min: 4,
    max: 64,
  },
];

/**
 * Build the canonical metric points across all five instrument families. The
 * scalar families carry several samples per series on their own step grid; the
 * distribution families are one point each, a minute apart from the window
 * start. All land in the populated first half of the window.
 */
function buildMetrics(): SyntheticMetricPoint[] {
  let index = 0;
  const at = (): number => WINDOW_START_MS + index++ * MINUTE_MS;

  const value = VALUE_METRIC_SPECS.flatMap((spec) =>
    spec.values.map((sampleValue, sampleIndex): SyntheticMetricPoint => ({
      service: spec.service,
      metric: spec.metric,
      kind: spec.kind,
      value: sampleValue,
      unit: spec.unit,
      timestampMs: sampleTime(spec, sampleIndex),
      startTimeMs:
        WINDOW_START_MS + (spec.offsetMinutes - METRIC_ACCUMULATION_LEAD_MINUTES) * MINUTE_MS,
      ...(Object.keys(spec.attributes).length > 0 ? { attributes: spec.attributes } : {}),
    })),
  );
  const histogram = HISTOGRAM_METRIC_SPECS.map((spec): SyntheticMetricPoint => ({
    service: spec.service,
    metric: HISTOGRAM_METRIC,
    kind: 'histogram',
    bounds: HISTOGRAM_BOUNDS,
    observations: spec.observations,
    unit: 'ms',
    timestampMs: at(),
  }));
  const summary = SUMMARY_METRIC_SPECS.map((spec): SyntheticMetricPoint => ({
    service: spec.service,
    metric: SUMMARY_METRIC,
    kind: 'summary',
    count: spec.count,
    sum: spec.sum,
    quantiles: spec.quantiles,
    unit: 'ms',
    timestampMs: at(),
  }));
  const expHistogram = EXP_HISTOGRAM_METRIC_SPECS.map((spec): SyntheticMetricPoint => ({
    service: spec.service,
    metric: EXP_HISTOGRAM_METRIC,
    kind: 'expHistogram',
    scale: spec.scale,
    count: spec.count,
    sum: spec.sum,
    zeroCount: spec.zeroCount,
    positiveOffset: spec.positiveOffset,
    positiveBucketCounts: spec.positiveBucketCounts,
    min: spec.min,
    max: spec.max,
    unit: 'By',
    timestampMs: at(),
  }));

  return [...value, ...histogram, ...summary, ...expHistogram];
}

/**
 * Build the canonical multi-signal dataset. Pure and deterministic — the same
 * call always returns identical records, so a single shared ingestion serves
 * every test.
 */
function buildCanonicalDataset(): TelemetryDataset {
  return {
    spans: SERVICE_SPECS.flatMap(buildServiceSpans),
    logs: buildLogs(),
    metrics: buildMetrics(),
  };
}

/**
 * The canonical, immutable dataset. Built once at module load; ingested by
 * scenarios that want the full, multi-service fixture.
 */
export const CANONICAL_DATASET: TelemetryDataset = buildCanonicalDataset();

/** Distinct service names present in the canonical dataset, sorted. */
export const CANONICAL_SERVICES: readonly string[] = [
  ...new Set(CANONICAL_DATASET.spans.map((span) => span.service)),
].sort();

/** Canonical spans belonging to a single service (for partial-data scenarios). */
export function serviceDataset(service: string): TelemetryDataset {
  return { spans: CANONICAL_DATASET.spans.filter((span) => span.service === service) };
}

/**
 * Flatten a span forest (depth-first, parents before children) into a list.
 * Tests that recompute expectations over a nested trace use this so the source
 * of truth stays the same tree the database ingested.
 */
export function flattenSpans(spans: SyntheticSpan[]): SyntheticSpan[] {
  return spans.flatMap((span) => [span, ...flattenSpans(span.children ?? [])]);
}

/**
 * A single, realistic distributed trace: `web` receives a request, calls `api`,
 * which issues two `db` queries. Four spans linked parent→child so the database
 * populates `ParentSpanId`, letting the waterfall assert real nesting and the
 * graph assert true caller→callee edges:
 *
 * ```
 * web  GET /orders (server)
 *  └─ api  handle (server)
 *      ├─ db  SELECT (client)
 *      └─ db  INSERT (client)
 * ```
 */
function traceTreeDataset(): TelemetryDataset {
  const base = WINDOW_START_MS + 5 * MINUTE_MS;
  const root: SyntheticSpan = {
    service: 'web',
    name: 'GET /orders',
    kind: 'server',
    startMs: base,
    durationMs: 120,
    status: 'ok',
    children: [
      {
        service: 'api',
        name: 'handle',
        kind: 'server',
        startMs: base + 5,
        durationMs: 90,
        status: 'ok',
        children: [
          {
            service: 'db',
            name: 'SELECT',
            kind: 'client',
            startMs: base + 10,
            durationMs: 30,
            status: 'ok',
          },
          {
            service: 'db',
            name: 'INSERT',
            kind: 'client',
            startMs: base + 45,
            durationMs: 25,
            status: 'ok',
          },
        ],
      },
    ],
  };
  return { spans: [root] };
}

/** The canonical nested trace, built once. */
export const TRACE_TREE_DATASET: TelemetryDataset = traceTreeDataset();

/**
 * Distinct caller→callee service edges in a span forest, as `"caller→callee"`
 * keys. A self-join on `ParentSpanId = SpanId` grouped by service produces one
 * row per distinct pair; this recomputes that set in plain JS.
 */
export function traceServiceEdges(spans: SyntheticSpan[]): Set<string> {
  const edges = new Set<string>();
  const walk = (span: SyntheticSpan): void => {
    for (const child of span.children ?? []) {
      edges.add(`${span.service}→${child.service}`);
      walk(child);
    }
  };
  spans.forEach(walk);
  return edges;
}

/**
 * Distinct services participating in any caller→callee edge of a span forest —
 * the node set a graph built from the parent/child self-join would contain.
 */
export function traceServiceNodes(spans: SyntheticSpan[]): Set<string> {
  const nodes = new Set<string>();
  const walk = (span: SyntheticSpan): void => {
    for (const child of span.children ?? []) {
      nodes.add(span.service);
      nodes.add(child.service);
      walk(child);
    }
  };
  spans.forEach(walk);
  return nodes;
}

/**
 * Build an ad-hoc dataset of evenly-spaced spans for one service, starting at
 * `startMs`. Useful for live-update scenarios where a second batch arrives in a
 * later time window.
 */
export function spanBatch(options: {
  service: string;
  kind?: SyntheticSpanKind;
  name?: string;
  startMs: number;
  stepMs: number;
  durationsMs: number[];
  status?: SyntheticSpanStatus;
}): TelemetryDataset {
  const spans: SyntheticSpan[] = options.durationsMs.map((durationMs, index) => ({
    service: options.service,
    name: options.name ?? 'op',
    kind: options.kind ?? 'server',
    startMs: options.startMs + index * options.stepMs,
    durationMs,
    status: options.status ?? 'ok',
  }));
  return { spans };
}
