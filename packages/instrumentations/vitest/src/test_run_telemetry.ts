import { readFileSync } from 'node:fs';
import type { Histogram, Tracer } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import type { Resource } from '@opentelemetry/resources';
import {
  AggregationTemporality,
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  BatchSpanProcessor,
  type SpanExporter,
} from '@opentelemetry/sdk-trace-base';
import {
  METRIC_VITEST_MODULE_DURATION,
  METRIC_VITEST_RUN_DURATION,
  METRIC_VITEST_TEST_DURATION,
} from './vitest_attributes.ts';

/** The package manifest, one directory above `src/` and the published `dist/`. */
const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  name: string;
  version: string;
};

/**
 * Large test suites can end thousands of spans within seconds, exceeding the
 * SDK's default queue of 2,048 spans.
 */
const SPAN_QUEUE_SIZE = 65_536;
const SPAN_EXPORT_DELAY_MS = 1_000;
const DEFAULT_EXPORT_TIMEOUT_MS = 1_000;
/** Watch mode keeps the process alive; each run end also flushes the metrics. */
const METRIC_EXPORT_INTERVAL_MS = 60_000;

/** Most unit tests finish in under 1 ms, so the ladder starts at 0.1 ms. */
const TEST_DURATION_BUCKETS = [
  0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
  30, 60,
];
const MODULE_DURATION_BUCKETS = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300, 600,
];
const RUN_DURATION_BUCKETS = [1, 2.5, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600];

/** The exporters a reporter sends to. `null` turns a signal off. */
export interface TestRunExporters {
  traces: SpanExporter | null;
  metrics: PushMetricExporter | null;
}

/** The histograms recorded for each run. */
export interface TestRunInstruments {
  testDuration: Histogram;
  moduleDuration: Histogram;
  runDuration: Histogram;
}

/** A tracer and the metric instruments of one reporter, with the providers that export them. */
export interface TestRunTelemetry {
  tracer: Tracer;
  instruments: TestRunInstruments;
  /**
   * Exports every ended span and the metrics recorded so far. An export
   * failure doesn't reject, so an unreachable collector doesn't fail the run.
   */
  forceFlush(): Promise<void>;
  /** Flushes and stops both providers. Export failures don't reject. */
  shutdown(): Promise<void>;
}

/**
 * Returns an OTLP/HTTP protobuf span exporter configured by the standard
 * `OTEL_EXPORTER_OTLP_*` variables, or `null` when `OTEL_TRACES_EXPORTER` is `none`.
 */
export function otlpTraceExporter(env: NodeJS.ProcessEnv): SpanExporter | null {
  return isNone(env.OTEL_TRACES_EXPORTER)
    ? null
    : new OTLPTraceExporter(exportTimeout(env, 'OTEL_EXPORTER_OTLP_TRACES_TIMEOUT'));
}

/**
 * Returns an OTLP/HTTP protobuf metric exporter with delta temporality, or
 * `null` when `OTEL_METRICS_EXPORTER` is `none`. With delta temporality each run
 * exports only the values it recorded, which a short-lived process needs.
 */
export function otlpMetricExporter(env: NodeJS.ProcessEnv): PushMetricExporter | null {
  return isNone(env.OTEL_METRICS_EXPORTER)
    ? null
    : new OTLPMetricExporter({
        temporalityPreference: AggregationTemporality.DELTA,
        ...exportTimeout(env, 'OTEL_EXPORTER_OTLP_METRICS_TIMEOUT'),
      });
}

/** Whether an `OTEL_*_EXPORTER` value is `none`, in any letter case. */
function isNone(value: string | undefined): boolean {
  return value?.trim().toLowerCase() === 'none';
}

/**
 * Returns a 1 s export timeout unless `OTEL_EXPORTER_OTLP_TIMEOUT` or the
 * signal-specific timeout variable is set. The SDK's 10 s default can delay a
 * run by about 7 s when the collector refuses the connection.
 */
function exportTimeout(env: NodeJS.ProcessEnv, signalVariable: string): { timeoutMillis?: number } {
  return env.OTEL_EXPORTER_OTLP_TIMEOUT === undefined && env[signalVariable] === undefined
    ? { timeoutMillis: DEFAULT_EXPORT_TIMEOUT_MS }
    : {};
}

/** Creates the tracer and meter providers for `resource`. */
export function createTestRunTelemetry(
  resource: Resource,
  exporters: TestRunExporters,
): TestRunTelemetry {
  const tracerProvider = new BasicTracerProvider({
    resource,
    spanProcessors:
      exporters.traces === null
        ? []
        : [
            new BatchSpanProcessor(exporters.traces, {
              maxQueueSize: SPAN_QUEUE_SIZE,
              scheduledDelayMillis: SPAN_EXPORT_DELAY_MS,
            }),
          ],
  });
  const meterProvider = new MeterProvider({
    resource,
    readers:
      exporters.metrics === null
        ? []
        : [
            new PeriodicExportingMetricReader({
              exporter: exporters.metrics,
              exportIntervalMillis: METRIC_EXPORT_INTERVAL_MS,
            }),
          ],
  });
  const meter = meterProvider.getMeter(PACKAGE.name, PACKAGE.version);
  return {
    tracer: tracerProvider.getTracer(PACKAGE.name, PACKAGE.version),
    instruments: {
      testDuration: meter.createHistogram(METRIC_VITEST_TEST_DURATION, {
        unit: 's',
        description: 'Duration of test cases that passed or failed.',
        advice: { explicitBucketBoundaries: TEST_DURATION_BUCKETS },
      }),
      moduleDuration: meter.createHistogram(METRIC_VITEST_MODULE_DURATION, {
        unit: 's',
        description:
          'Duration of test modules, from the start of their setup and import to their last test result.',
        advice: { explicitBucketBoundaries: MODULE_DURATION_BUCKETS },
      }),
      runDuration: meter.createHistogram(METRIC_VITEST_RUN_DURATION, {
        unit: 's',
        description: 'Duration of test runs.',
        advice: { explicitBucketBoundaries: RUN_DURATION_BUCKETS },
      }),
    },
    async forceFlush() {
      await Promise.allSettled([tracerProvider.forceFlush(), meterProvider.forceFlush()]);
    },
    async shutdown() {
      await Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()]);
    },
  };
}
