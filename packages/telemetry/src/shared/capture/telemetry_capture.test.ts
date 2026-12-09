import { SpanStatusCode, trace, context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { SeverityNumber, logs } from '@opentelemetry/api-logs';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURE_SPAN_CAPACITY, TelemetryCapture } from './telemetry_capture.ts';

describe('TelemetryCapture', () => {
  afterEach(() => {
    logs.disable();
  });

  function createProviders(capture: TelemetryCapture) {
    const tracerProvider = new BasicTracerProvider({
      spanProcessors: [capture.spanProcessor],
    });
    const loggerProvider = new LoggerProvider({
      processors: [capture.logRecordProcessor],
    });
    logs.setGlobalLoggerProvider(loggerProvider);
    return { tracer: tracerProvider.getTracer('test-scope'), logger: logs.getLogger('test') };
  }

  it('retains finished spans and emitted log records as domain records', () => {
    const capture = new TelemetryCapture();
    const { tracer, logger } = createProviders(capture);

    const failed = tracer.startSpan('failed');
    failed.setStatus({ code: SpanStatusCode.ERROR, message: 'boom' });
    failed.setAttribute('custom.attr', 'value');
    failed.end();
    tracer.startSpan('ok').end();
    logger.emit({ severityNumber: SeverityNumber.ERROR, body: 'exploded' });
    logger.emit({ severityNumber: SeverityNumber.INFO, body: 'benign' });

    expect(
      capture.getSpans().map((s) => ({ name: s.name, scope: s.scope, error: s.error })),
    ).toEqual([
      { name: 'failed', scope: 'test-scope', error: true },
      { name: 'ok', scope: 'test-scope', error: false },
    ]);
    const [failedSpan] = capture.getSpans();
    expect(failedSpan.attributes['custom.attr']).toBe('value');
    expect(failedSpan.endMs).toBeGreaterThanOrEqual(failedSpan.startMs);
    expect(failedSpan.spanId).toMatch(/^[0-9a-f]{16}$/);

    expect(capture.getLogs().map((l) => ({ body: l.body, error: l.error }))).toEqual([
      { body: 'exploded', error: true },
      { body: 'benign', error: false },
    ]);
  });

  it('correlates a log emitted inside an active span to that span', () => {
    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
    try {
      const capture = new TelemetryCapture();
      const { tracer, logger } = createProviders(capture);

      const span = tracer.startSpan('owning');
      context.with(trace.setSpan(context.active(), span), () => {
        logger.emit({ severityNumber: SeverityNumber.ERROR, body: 'in-span' });
      });
      span.end();

      expect(capture.getLogs()[0].spanId).toBe(capture.getSpans()[0].spanId);
    } finally {
      context.disable();
    }
  });

  it('evicts oldest spans beyond capacity and keeps array identity stable per read', () => {
    const capture = new TelemetryCapture();
    const { tracer } = createProviders(capture);

    for (let i = 0; i < CAPTURE_SPAN_CAPACITY + 5; i++) {
      tracer.startSpan(`span-${i}`).end();
    }

    const spans = capture.getSpans();
    expect(spans).toHaveLength(CAPTURE_SPAN_CAPACITY);
    expect(spans[0].name).toBe('span-5');
    expect(spans[spans.length - 1].name).toBe(`span-${CAPTURE_SPAN_CAPACITY + 4}`);
    expect(capture.getSpans()).toBe(spans);

    tracer.startSpan('next').end();
    const after = capture.getSpans();
    expect(after).not.toBe(spans);
    expect(after[0].name).toBe('span-6');
    expect(after[after.length - 1].name).toBe('next');
  });

  it('coalesces notifications per microtask and stops after unsubscribe', async () => {
    const capture = new TelemetryCapture();
    const { tracer } = createProviders(capture);

    let notified = 0;
    const unsubscribe = capture.subscribe(() => {
      notified++;
    });

    tracer.startSpan('a').end();
    tracer.startSpan('b').end();
    tracer.startSpan('c').end();
    expect(notified).toBe(0);
    await Promise.resolve();
    expect(notified).toBe(1);
    expect(capture.getSpans()).toHaveLength(3);

    unsubscribe();
    tracer.startSpan('d').end();
    await Promise.resolve();
    expect(notified).toBe(1);
  });
});
