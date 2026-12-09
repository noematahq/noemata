import path from 'node:path';
import { SpanStatusCode } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  type HistogramMetricData,
} from '@opentelemetry/sdk-metrics';
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createVitest } from 'vitest/node';
import { OpenTelemetryReporter, spanContextFromEnvironment } from './opentelemetry_reporter.ts';

const FIXTURES_DIR = path.join(import.meta.dirname, 'fixtures');
const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const LINKED_SPAN_ID = 'b7ad6b7169203331';

/** Attributes whose values depend on timing. The tests check that they are present. */
const TIMING_ATTRIBUTES = [
  'vitest.module.collect_duration',
  'vitest.module.setup_duration',
  'vitest.module.environment_setup_duration',
  'vitest.module.prepare_duration',
  'vitest.module.execution_duration',
];

interface Recording {
  spans: ReadableSpan[];
  metrics: InMemoryMetricExporter;
}

type VitestOptions = NonNullable<Parameters<typeof createVitest>[1]>;

/**
 * Runs fixture modules in a nested Vitest with the reporter and in-memory
 * exporters, with `TRACEPARENT` set to a span in another trace. `env` sets
 * environment variables for the run, and `options` adds Vitest options.
 */
async function runFixtures(
  include: string[],
  { env = {}, options = {} }: { env?: Record<string, string>; options?: VitestOptions } = {},
): Promise<Recording> {
  vi.stubEnv('TRACEPARENT', `00-${TRACE_ID}-${LINKED_SPAN_ID}-01`);
  vi.stubEnv('TRACESTATE', undefined);
  // The reporter reads these from the environment, which a developer's shell may set.
  for (const name of [
    'OTEL_SDK_DISABLED',
    'OTEL_SERVICE_NAME',
    'OTEL_RESOURCE_ATTRIBUTES',
    'OTEL_TRACES_EXPORTER',
    'OTEL_METRICS_EXPORTER',
  ]) {
    vi.stubEnv(name, undefined);
  }
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  const traceExporter = new InMemorySpanExporter();
  const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
  const reporter = new OpenTelemetryReporter({ traceExporter, metricExporter });
  const exitCode = process.exitCode;
  const vitest = await createVitest('test', {
    root: FIXTURES_DIR,
    config: false,
    include,
    watch: false,
    includeTaskLocation: true,
    reporters: [reporter],
    ...options,
  });
  try {
    await vitest.start();
    // `onTestRunEnd` flushes before `start` resolves; keep the spans before `close` resets them.
    return { spans: [...traceExporter.getFinishedSpans()], metrics: metricExporter };
  } finally {
    await vitest.close();
    // A failed nested run sets the exit code of this worker.
    process.exitCode = exitCode;
    vi.unstubAllEnvs();
  }
}

/** Serializes spans by name, replacing span IDs with parent names and absolute paths with relative ones. */
function serializeSpans(spans: ReadableSpan[]) {
  const namesById = new Map(spans.map((span) => [span.spanContext().spanId, span.name]));
  return Object.fromEntries(
    spans
      .map((span) => {
        const parentId = span.parentSpanContext?.spanId;
        const attributes = Object.fromEntries(
          Object.entries(span.attributes)
            .filter(([key]) => !TIMING_ATTRIBUTES.includes(key))
            .map(([key, value]) => [
              key,
              key === 'code.file.path' ? path.relative(FIXTURES_DIR, String(value)) : value,
            ])
            .sort(([a], [b]) => String(a).localeCompare(String(b))),
        );
        return [
          span.name,
          {
            parent: parentId === undefined ? null : (namesById.get(parentId) ?? parentId),
            status: SpanStatusCode[span.status.code],
            attributes,
            exceptions: span.events
              .filter((event) => event.name === 'exception')
              .map((event) => event.attributes?.['exception.type']),
          },
        ] as const;
      })
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** Serializes each histogram as its data points' attributes and counts. */
function serializeHistograms(exporter: InMemoryMetricExporter) {
  const histograms = exporter
    .getMetrics()
    .flatMap((resourceMetrics) => resourceMetrics.scopeMetrics)
    .flatMap((scopeMetrics) => scopeMetrics.metrics) as HistogramMetricData[];
  return Object.fromEntries(
    histograms.map((metric) => [
      metric.descriptor.name,
      {
        unit: metric.descriptor.unit,
        temporality: AggregationTemporality[metric.aggregationTemporality],
        points: metric.dataPoints
          .map((point) => ({ attributes: point.attributes, count: point.value.count }))
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      },
    ]),
  );
}

describe('OpenTelemetryReporter', () => {
  let recording: Recording;

  beforeAll(async () => {
    recording = await runFixtures(['results.fixture.ts', 'import_error.fixture.ts']);
  });

  it('exports a span for the run, each module, and each test that passed or failed', () => {
    expect(serializeSpans(recording.spans)).toEqual({
      'vitest run': {
        parent: null,
        status: 'ERROR',
        attributes: {
          'error.type': 'test_failure',
          'vitest.run.failed_test_count': 1,
          'vitest.run.module_count': 2,
          'vitest.run.passed_test_count': 2,
          'vitest.run.result': 'failed',
          'vitest.run.skipped_test_count': 2,
        },
        exceptions: [],
      },
      'results.fixture.ts': {
        parent: 'vitest run',
        status: 'ERROR',
        attributes: {
          'code.file.path': 'results.fixture.ts',
          'error.type': 'test_failure',
          'test.suite.name': 'results.fixture.ts',
          'test.suite.run.status': 'failure',
          'vitest.module.failed_test_count': 1,
          'vitest.module.passed_test_count': 2,
          'vitest.module.skipped_test_count': 2,
        },
        exceptions: [],
      },
      'import_error.fixture.ts': {
        parent: 'vitest run',
        status: 'ERROR',
        attributes: {
          'code.file.path': 'import_error.fixture.ts',
          'error.type': 'SyntaxError',
          'test.suite.name': 'import_error.fixture.ts',
          'test.suite.run.status': 'failure',
          'vitest.module.failed_test_count': 0,
          'vitest.module.passed_test_count': 0,
          'vitest.module.skipped_test_count': 0,
        },
        exceptions: ['SyntaxError'],
      },
      'arithmetic > adds': {
        parent: 'results.fixture.ts',
        status: 'UNSET',
        attributes: {
          'code.column.number': 3,
          'code.file.path': 'results.fixture.ts',
          'code.line.number': 6,
          'test.case.name': 'results.fixture.ts > arithmetic > adds',
          'test.case.result.status': 'pass',
          'test.suite.name': 'results.fixture.ts',
          'vitest.test.flaky': false,
          'vitest.test.slow': false,
        },
        exceptions: [],
      },
      'arithmetic > subtracts': {
        parent: 'results.fixture.ts',
        status: 'ERROR',
        attributes: {
          'code.column.number': 3,
          'code.file.path': 'results.fixture.ts',
          'code.line.number': 10,
          'error.type': 'AssertionError',
          'test.case.name': 'results.fixture.ts > arithmetic > subtracts',
          'test.case.result.status': 'fail',
          'test.suite.name': 'results.fixture.ts',
          'vitest.test.flaky': false,
          'vitest.test.slow': false,
        },
        exceptions: ['AssertionError'],
      },
      'passes on retry': {
        parent: 'results.fixture.ts',
        status: 'UNSET',
        attributes: {
          'code.column.number': 1,
          'code.file.path': 'results.fixture.ts',
          'code.line.number': 19,
          'test.case.name': 'results.fixture.ts > passes on retry',
          'test.case.result.status': 'pass',
          'test.suite.name': 'results.fixture.ts',
          'vitest.test.flaky': true,
          'vitest.test.retry_count': 1,
          'vitest.test.slow': false,
        },
        exceptions: [],
      },
    });
  });

  it('starts a trace whose run span links to the span in TRACEPARENT', () => {
    const traceIds = new Set(recording.spans.map((span) => span.spanContext().traceId));
    const runSpan = recording.spans.find((span) => span.name === 'vitest run')!;
    expect({
      traceCount: traceIds.size,
      joinsLinkedTrace: traceIds.has(TRACE_ID),
      links: runSpan.links.map((link) => ({
        traceId: link.context.traceId,
        spanId: link.context.spanId,
      })),
    }).toEqual({
      traceCount: 1,
      joinsLinkedTrace: false,
      links: [{ traceId: TRACE_ID, spanId: LINKED_SPAN_ID }],
    });
  });

  it('records module timings in seconds', () => {
    const moduleSpan = recording.spans.find((span) => span.name === 'results.fixture.ts');
    for (const key of TIMING_ATTRIBUTES) {
      expect(moduleSpan?.attributes[key], key).toBeTypeOf('number');
    }
  });

  it('places every span inside its parent span', () => {
    expect(spansOutsideTheirParent(recording.spans)).toEqual([]);
  });

  it('describes the run with a vitest service resource', () => {
    const attributes = recording.spans[0]!.resource.attributes;
    expect(attributes).toMatchObject({
      'service.name': 'vitest',
      'service.version': expect.any(String),
      'vitest.root': FIXTURES_DIR,
      'vitest.watch': false,
      'vcs.ref.head.revision': expect.stringMatching(/^[0-9a-f]{40}$/),
      'host.name': expect.any(String),
      'os.type': expect.any(String),
    });
  });

  it('records delta duration histograms for tests, modules and the run', () => {
    expect(serializeHistograms(recording.metrics)).toEqual({
      'vitest.test.duration': {
        unit: 's',
        temporality: 'DELTA',
        points: [
          {
            attributes: {
              'test.case.result.status': 'fail',
              'test.suite.name': 'results.fixture.ts',
            },
            count: 1,
          },
          {
            attributes: {
              'test.case.result.status': 'pass',
              'test.suite.name': 'results.fixture.ts',
            },
            count: 2,
          },
        ],
      },
      'vitest.module.duration': {
        unit: 's',
        temporality: 'DELTA',
        points: [
          {
            attributes: {
              'test.suite.name': 'import_error.fixture.ts',
              'test.suite.run.status': 'failure',
            },
            count: 1,
          },
          {
            attributes: {
              'test.suite.name': 'results.fixture.ts',
              'test.suite.run.status': 'failure',
            },
            count: 1,
          },
        ],
      },
      'vitest.run.duration': {
        unit: 's',
        temporality: 'DELTA',
        points: [{ attributes: { 'vitest.run.result': 'failed' }, count: 1 }],
      },
    });
  });
});

describe('OpenTelemetryReporter with errors outside the tests', () => {
  it('fails a run whose tests passed', async () => {
    const { spans, metrics } = await runFixtures(['unhandled_error.fixture.ts']);
    const runSpan = spans.find((span) => span.name === 'vitest run')!;
    expect({
      result: runSpan.attributes['vitest.run.result'],
      errorType: runSpan.attributes['error.type'],
      status: SpanStatusCode[runSpan.status.code],
      runDuration: serializeHistograms(metrics)['vitest.run.duration']?.points,
    }).toEqual({
      result: 'failed',
      errorType: 'unhandled_error',
      status: 'ERROR',
      runDuration: [{ attributes: { 'vitest.run.result': 'failed' }, count: 1 }],
    });
  });
});

describe('OpenTelemetryReporter with failing hooks', () => {
  it('records module and describe hook errors on the module span', async () => {
    const { spans } = await runFixtures([
      'module_hook.fixture.ts',
      'suite_hook.fixture.ts',
      'results.fixture.ts',
    ]);
    expect(serializeModuleSpans(spans)).toEqual({
      'module_hook.fixture.ts': {
        status: 'failure',
        errorType: 'RangeError',
        message: 'module beforeAll failed',
        exceptions: ['RangeError: module beforeAll failed'],
      },
      'results.fixture.ts': {
        status: 'failure',
        errorType: 'test_failure',
        message: '1 failed test',
        exceptions: [],
      },
      'suite_hook.fixture.ts': {
        status: 'failure',
        errorType: 'TypeError',
        message: 'describe afterAll failed',
        exceptions: ['TypeError: describe afterAll failed'],
      },
    });
  });
});

describe('OpenTelemetryReporter after a bail', () => {
  it('marks a module that the bail cut off as aborted', async () => {
    const { spans } = await runFixtures(['bail_failure.fixture.ts', 'bail_cut_off.fixture.ts'], {
      options: { bail: 1, maxWorkers: 2, fileParallelism: true },
    });
    const runSpan = spans.find((span) => span.name === 'vitest run')!;
    expect({
      result: runSpan.attributes['vitest.run.result'],
      modules: Object.fromEntries(
        Object.entries(serializeModuleSpans(spans)).map(([name, { status }]) => [name, status]),
      ),
      outsideParent: spansOutsideTheirParent(spans),
    }).toEqual({
      result: 'interrupted',
      modules: { 'bail_cut_off.fixture.ts': 'aborted', 'bail_failure.fixture.ts': 'failure' },
      outsideParent: [],
    });
  });

  it('preserves a self-skipped test when bail aborts its module', async () => {
    const { spans } = await runFixtures(
      ['bail_failure.fixture.ts', 'bail_runtime_skip.fixture.ts'],
      { options: { bail: 1, maxWorkers: 2, fileParallelism: true } },
    );
    expect(
      Object.fromEntries(
        Object.entries(serializeModuleSpans(spans)).map(([name, { status }]) => [name, status]),
      ),
    ).toEqual({ 'bail_failure.fixture.ts': 'failure', 'bail_runtime_skip.fixture.ts': 'success' });
  });
});

describe('OpenTelemetryReporter in typecheck mode', () => {
  it('counts type tests on the run span without module or test spans', async () => {
    const { spans, metrics } = await runFixtures(['typecheck.fixture.ts'], {
      options: {
        typecheck: {
          enabled: true,
          only: true,
          include: ['typecheck.fixture.ts'],
          tsconfig: path.join(FIXTURES_DIR, 'tsconfig.typecheck.json'),
        },
      },
    });
    expect({
      spans: spans.map((span) => [span.name, span.attributes['vitest.run.passed_test_count']]),
      histograms: Object.keys(serializeHistograms(metrics)),
    }).toEqual({
      spans: [['vitest run', 1]],
      histograms: ['vitest.run.duration'],
    });
  });
});

describe('OpenTelemetryReporter resource and environment', () => {
  it('starts from the SDK resource and applies OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES', async () => {
    const { spans } = await runFixtures(['module_hook.fixture.ts'], {
      env: {
        OTEL_SERVICE_NAME: 'unit-tests',
        OTEL_RESOURCE_ATTRIBUTES: 'service.version=override,deployment.environment.name=ci',
      },
    });
    expect(spans[0]!.resource.attributes).toMatchObject({
      'service.name': 'unit-tests',
      'service.version': 'override',
      'deployment.environment.name': 'ci',
      'telemetry.sdk.name': 'opentelemetry',
      'telemetry.sdk.language': 'nodejs',
      'telemetry.sdk.version': expect.any(String),
    });
  });

  it('turns off when OTEL_SDK_DISABLED is true in any letter case', async () => {
    const { spans, metrics } = await runFixtures(['module_hook.fixture.ts'], {
      env: { OTEL_SDK_DISABLED: 'TRUE' },
    });
    expect({ spans: spans.length, metrics: metrics.getMetrics().length }).toEqual({
      spans: 0,
      metrics: 0,
    });
  });
});

describe('OpenTelemetryReporter module timing', () => {
  it('spans the import, the hooks and the tests', async () => {
    const { spans } = await runFixtures(['timing.fixture.ts']);
    const moduleSpan = spans.find((span) => span.name === 'timing.fixture.ts')!;
    const testSpan = spans.find((span) => span.name === 'takes 10 ms')!;
    // The fixture sleeps 150 ms while importing, 150 ms in `beforeAll` and 10 ms in its test.
    expect({
      moduleAtLeast310Ms: hrTimeMs(moduleSpan.duration) >= 310,
      collectAtLeast150Ms: Number(moduleSpan.attributes['vitest.module.collect_duration']) >= 0.15,
      executionAtLeast160Ms:
        Number(moduleSpan.attributes['vitest.module.execution_duration']) >= 0.16,
      testInsideModule:
        hrTimeMs(testSpan.startTime) >= hrTimeMs(moduleSpan.startTime) &&
        hrTimeMs(testSpan.endTime) <= hrTimeMs(moduleSpan.endTime),
    }).toEqual({
      moduleAtLeast310Ms: true,
      collectAtLeast150Ms: true,
      executionAtLeast160Ms: true,
      testInsideModule: true,
    });
  });
});

describe('spanContextFromEnvironment', () => {
  it('returns the remote span in TRACEPARENT', () => {
    const spanContext = spanContextFromEnvironment({
      TRACEPARENT: `00-${TRACE_ID}-${LINKED_SPAN_ID}-01`,
      TRACESTATE: 'vendor=value',
    });
    expect({
      traceId: spanContext?.traceId,
      spanId: spanContext?.spanId,
      isRemote: spanContext?.isRemote,
      traceState: spanContext?.traceState?.serialize(),
    }).toEqual({
      traceId: TRACE_ID,
      spanId: LINKED_SPAN_ID,
      isRemote: true,
      traceState: 'vendor=value',
    });
  });

  it('returns null when TRACEPARENT is unset or invalid', () => {
    expect(spanContextFromEnvironment({})).toBeNull();
    expect(spanContextFromEnvironment({ TRACEPARENT: 'invalid' })).toBeNull();
  });
});

/** Names the spans that start before or end after their parent span, or that have no duration. */
function spansOutsideTheirParent(spans: ReadableSpan[]): string[] {
  const byId = new Map(spans.map((span) => [span.spanContext().spanId, span]));
  return spans
    .filter((span) => {
      const parentId = span.parentSpanContext?.spanId;
      const parent = parentId === undefined ? undefined : byId.get(parentId);
      return (
        hrTimeMs(span.duration) <= 0 ||
        (parent !== undefined &&
          (hrTimeMs(span.startTime) < hrTimeMs(parent.startTime) ||
            hrTimeMs(span.endTime) > hrTimeMs(parent.endTime)))
      );
    })
    .map((span) => span.name);
}

/** Serializes the module spans by name: status, `error.type`, status message and exceptions. */
function serializeModuleSpans(spans: ReadableSpan[]) {
  return Object.fromEntries(
    spans
      .filter((span) => span.attributes['test.suite.run.status'] !== undefined)
      .map(
        (span) =>
          [
            span.name,
            {
              status: span.attributes['test.suite.run.status'],
              errorType: span.attributes['error.type'],
              message: span.status.message,
              exceptions: span.events.map(
                (event) =>
                  `${String(event.attributes?.['exception.type'])}: ${String(event.attributes?.['exception.message'])}`,
              ),
            },
          ] as const,
      )
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function hrTimeMs([seconds, nanoseconds]: [number, number]): number {
  return seconds * 1000 + nanoseconds / 1e6;
}
