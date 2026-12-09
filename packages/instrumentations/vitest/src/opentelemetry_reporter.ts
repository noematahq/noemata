import { defaultTextMapGetter, ROOT_CONTEXT, type SpanContext, trace } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  defaultResource,
  detectResources,
  envDetector,
  hostDetector,
  osDetector,
  type Resource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { SpanExporter } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import type { Reporter, SerializedError, TestModule, TestRunEndReason, Vitest } from 'vitest/node';
import { TestRunRecorder } from './test_run_recorder.ts';
import {
  createTestRunTelemetry,
  otlpMetricExporter,
  otlpTraceExporter,
  type TestRunTelemetry,
} from './test_run_telemetry.ts';
import { readVcsAttributes } from './vcs_attributes.ts';
import { ATTR_VITEST_ROOT, ATTR_VITEST_WATCH } from './vitest_attributes.ts';

const SERVICE_NAME = 'vitest';

export interface OpenTelemetryReporterOptions {
  /** Replaces the OTLP span exporter. */
  traceExporter?: SpanExporter;
  /** Replaces the OTLP metric exporter. Use delta temporality. */
  metricExporter?: PushMetricExporter;
}

/**
 * A Vitest reporter that exports each test run as a trace, with a span for the
 * run, each test module and each test that passed or failed, plus duration
 * histograms for tests, modules and runs. It runs in Vitest's main process, so
 * test workers don't load an OpenTelemetry SDK.
 *
 * Each run starts a new trace. When `TRACEPARENT` is set, the run span links to
 * the span it identifies. `OTEL_SDK_DISABLED=true` turns the reporter off.
 */
export class OpenTelemetryReporter implements Reporter {
  readonly #options: OpenTelemetryReporterOptions;
  /** `null` before `onInit` and when every signal is turned off. */
  #telemetry: Promise<TestRunTelemetry> | null = null;
  #rootDir = '';
  /** The run in progress; `null` between runs. */
  #recorder: TestRunRecorder | null = null;

  constructor(options: OpenTelemetryReporterOptions = {}) {
    this.#options = options;
  }

  onInit(vitest: Vitest): void {
    if (isSdkDisabled(process.env)) {
      return;
    }
    const exporters = {
      traces: this.#options.traceExporter ?? otlpTraceExporter(process.env),
      metrics: this.#options.metricExporter ?? otlpMetricExporter(process.env),
    };
    if (exporters.traces === null && exporters.metrics === null) {
      return;
    }
    this.#rootDir = vitest.config.root;
    const telemetry = detectResource(vitest).then((resource) =>
      createTestRunTelemetry(resource, exporters),
    );
    this.#telemetry = telemetry;
    vitest.onClose(async () => {
      await (await telemetry).shutdown();
    });
  }

  async onTestRunStart(): Promise<void> {
    const startTime = Date.now();
    if (this.#telemetry === null) {
      return;
    }
    this.#recorder = new TestRunRecorder(await this.#telemetry, {
      rootDir: this.#rootDir,
      link: spanContextFromEnvironment(process.env),
      startTime,
    });
  }

  onTestModuleStart(testModule: TestModule): void {
    this.#recorder?.moduleStarted(testModule, Date.now());
  }

  onTestModuleEnd(testModule: TestModule): void {
    this.#recorder?.moduleEnded(testModule, Date.now());
  }

  async onTestRunEnd(
    testModules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<SerializedError>,
    reason: TestRunEndReason,
  ): Promise<void> {
    const recorder = this.#recorder;
    if (recorder === null || this.#telemetry === null) {
      return;
    }
    this.#recorder = null;
    recorder.end(testModules, unhandledErrors, reason, Date.now());
    await (await this.#telemetry).forceFlush();
  }
}

export default OpenTelemetryReporter;

/**
 * The resource of every span and metric: the SDK's `telemetry.sdk.*`
 * attributes, `service.name` `vitest`, the Vitest version, the Git checkout,
 * and the host and OS. `OTEL_SERVICE_NAME` and
 * `OTEL_RESOURCE_ATTRIBUTES` override these attributes.
 */
async function detectResource(vitest: Vitest): Promise<Resource> {
  const vcsAttributes = await readVcsAttributes(vitest.config.root);
  return defaultResource()
    .merge(
      resourceFromAttributes({
        [ATTR_SERVICE_NAME]: SERVICE_NAME,
        [ATTR_SERVICE_VERSION]: vitest.version,
        [ATTR_VITEST_ROOT]: vitest.config.root,
        [ATTR_VITEST_WATCH]: vitest.config.watch,
        ...vcsAttributes,
      }),
    )
    .merge(detectResources({ detectors: [hostDetector, osDetector, envDetector] }));
}

/** Whether `OTEL_SDK_DISABLED` is `true`, in any letter case. */
function isSdkDisabled(env: NodeJS.ProcessEnv): boolean {
  return env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true';
}

/**
 * Returns the span context of the W3C trace parent in `TRACEPARENT` and
 * `TRACESTATE`, following the OpenTelemetry environment-variable carrier
 * specification, or `null` when `TRACEPARENT` is unset or invalid.
 */
export function spanContextFromEnvironment(env: NodeJS.ProcessEnv): SpanContext | null {
  const carrier: Record<string, string> = {};
  if (env.TRACEPARENT !== undefined) {
    carrier.traceparent = env.TRACEPARENT;
  }
  if (env.TRACESTATE !== undefined) {
    carrier.tracestate = env.TRACESTATE;
  }
  const context = new W3CTraceContextPropagator().extract(
    ROOT_CONTEXT,
    carrier,
    defaultTextMapGetter,
  );
  return trace.getSpanContext(context) ?? null;
}
