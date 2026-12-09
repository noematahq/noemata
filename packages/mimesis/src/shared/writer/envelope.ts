import type { OtelLogRecord } from '../otlp/log.ts';
import type {
  OtelExpHistogramDataPoint,
  OtelExpHistogramMetric,
  OtelGaugeDataPoint,
  OtelGaugeMetric,
  OtelHistogramDataPoint,
  OtelHistogramMetric,
  OtelSumDataPoint,
  OtelSumMetric,
  OtelSummaryDataPoint,
  OtelSummaryMetric,
} from '../otlp/metric.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import type { OtelSpan } from '../otlp/span.ts';

interface ResourceScope {
  resource: OtelResource;
  scope: OtelInstrumentationScope;
}

export interface TraceEnvelope extends ResourceScope {
  span: OtelSpan;
}

export interface LogEnvelope extends ResourceScope {
  log: OtelLogRecord;
}

export interface SumEnvelope extends ResourceScope {
  metric: OtelSumMetric;
  point: OtelSumDataPoint;
}

export interface GaugeEnvelope extends ResourceScope {
  metric: OtelGaugeMetric;
  point: OtelGaugeDataPoint;
}

export interface HistogramEnvelope extends ResourceScope {
  metric: OtelHistogramMetric;
  point: OtelHistogramDataPoint;
}

export interface ExpHistogramEnvelope extends ResourceScope {
  metric: OtelExpHistogramMetric;
  point: OtelExpHistogramDataPoint;
}

export interface SummaryEnvelope extends ResourceScope {
  metric: OtelSummaryMetric;
  point: OtelSummaryDataPoint;
}

/**
 * Discriminated by signal-specific key. Each envelope carries its own
 * resource + scope so writers can route to the correct table per item
 * without state. The writer's exhaustiveness check enforces coverage
 * when a new signal lands.
 */
export type Envelope =
  | { trace: TraceEnvelope }
  | { log: LogEnvelope }
  | { sum: SumEnvelope }
  | { gauge: GaugeEnvelope }
  | { histogram: HistogramEnvelope }
  | { expHistogram: ExpHistogramEnvelope }
  | { summary: SummaryEnvelope };

export function isTrace(env: Envelope): env is { trace: TraceEnvelope } {
  return 'trace' in env;
}
export function isLog(env: Envelope): env is { log: LogEnvelope } {
  return 'log' in env;
}
export function isSum(env: Envelope): env is { sum: SumEnvelope } {
  return 'sum' in env;
}
export function isGauge(env: Envelope): env is { gauge: GaugeEnvelope } {
  return 'gauge' in env;
}
export function isHistogram(env: Envelope): env is { histogram: HistogramEnvelope } {
  return 'histogram' in env;
}
export function isExpHistogram(env: Envelope): env is { expHistogram: ExpHistogramEnvelope } {
  return 'expHistogram' in env;
}
export function isSummary(env: Envelope): env is { summary: SummaryEnvelope } {
  return 'summary' in env;
}
