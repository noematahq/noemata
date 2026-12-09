import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearEnvironmentTrace, runInEnvironmentTrace } from './environment_trace.ts';

const TRACE_ID = '61a72cf353c4ae685b6bcad41d1616ac';
const PARENT_SPAN_ID = '7a4c8aa169381f8a';
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_SPAN_ID}-01`;

beforeEach(() => {
  vi.stubEnv('TRACEPARENT', TRACEPARENT);
  vi.stubEnv('TRACESTATE', 'vendor=value');
});

afterEach(() => {
  vi.unstubAllEnvs();
  trace.disable();
  context.disable();
});

it.each([
  { name: 'with a context manager', contextManager: true },
  { name: 'without a context manager', contextManager: false },
])(
  'runs in a span under the environment trace and hands that span to child processes $name',
  async ({ contextManager }) => {
    const exporter = new InMemorySpanExporter();
    if (contextManager) {
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    }
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
    );

    const during = await runInEnvironmentTrace('noemata', async () => ({
      traceparent: process.env.TRACEPARENT,
      tracestate: process.env.TRACESTATE,
    }));

    const [span] = exporter.getFinishedSpans();
    expect({
      name: span?.name,
      traceId: span?.spanContext().traceId,
      parentSpanId: span?.parentSpanContext?.spanId,
    }).toEqual({ name: 'noemata', traceId: TRACE_ID, parentSpanId: PARENT_SPAN_ID });
    expect(during).toEqual({
      traceparent: `00-${TRACE_ID}-${span?.spanContext().spanId}-01`,
      tracestate: 'vendor=value',
    });
    expect({ traceparent: process.env.TRACEPARENT, tracestate: process.env.TRACESTATE }).toEqual({
      traceparent: TRACEPARENT,
      tracestate: 'vendor=value',
    });
  },
);

it('clears the environment trace', () => {
  clearEnvironmentTrace();

  expect([process.env.TRACEPARENT, process.env.TRACESTATE]).toEqual([undefined, undefined]);
});
