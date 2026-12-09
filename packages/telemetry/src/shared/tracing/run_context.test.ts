import { context, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ATTR_NOEMATA_NODE_ID, ATTR_NOEMATA_RUN_ID } from '../semconv.ts';
import { NodeContextSpanProcessor, withNodeTelemetryContext } from './node_context.ts';
import { RunContextLogRecordProcessor, withRunTelemetryContext } from './run_context.ts';

describe('run telemetry context', () => {
  let spanExporter: InMemorySpanExporter;
  let logExporter: InMemoryLogRecordExporter;

  beforeEach(() => {
    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    spanExporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new NodeContextSpanProcessor(), new SimpleSpanProcessor(spanExporter)],
      }),
    );

    logExporter = new InMemoryLogRecordExporter();
    logs.setGlobalLoggerProvider(
      new LoggerProvider({
        processors: [
          new RunContextLogRecordProcessor(),
          new SimpleLogRecordProcessor({ exporter: logExporter }),
        ],
      }),
    );
  });

  afterEach(() => {
    trace.disable();
    logs.disable();
    context.disable();
  });

  it('stamps the run id on spans inside the scope only', () => {
    const tracer = trace.getTracer('test');

    withRunTelemetryContext('run-1', () => {
      tracer.startSpan('inside').end();
    });
    tracer.startSpan('outside').end();

    expect(
      Object.fromEntries(
        spanExporter.getFinishedSpans().map((s) => [s.name, s.attributes[ATTR_NOEMATA_RUN_ID]]),
      ),
    ).toEqual({ inside: 'run-1', outside: undefined });
  });

  it('stamps the run id on log records inside the scope only', () => {
    const logger = logs.getLogger('test');

    withRunTelemetryContext('run-1', () => {
      logger.emit({ body: 'inside' });
    });
    logger.emit({ body: 'outside' });

    expect(
      Object.fromEntries(
        logExporter.getFinishedLogRecords().map((r) => [r.body, r.attributes[ATTR_NOEMATA_RUN_ID]]),
      ),
    ).toEqual({ inside: 'run-1', outside: undefined });
  });

  it('stamps work with no engine node behind it — the run owns that too', () => {
    withRunTelemetryContext('run-1', () => {
      trace.getTracer('test').startSpan('sampling').end();
    });

    const [span] = spanExporter.getFinishedSpans();
    expect({
      run: span.attributes[ATTR_NOEMATA_RUN_ID],
      node: span.attributes[ATTR_NOEMATA_NODE_ID],
    }).toEqual({ run: 'run-1', node: undefined });
  });

  it('carries both ids when a node scope nests inside the run', () => {
    withRunTelemetryContext('run-1', () => {
      withNodeTelemetryContext(
        { nodeId: '$/0/body/0', nodePath: () => '$/0/body/0', nodeType: null },
        () => {
          trace.getTracer('test').startSpan('query').end();
        },
      );
    });

    const [span] = spanExporter.getFinishedSpans();
    expect({
      run: span.attributes[ATTR_NOEMATA_RUN_ID],
      node: span.attributes[ATTR_NOEMATA_NODE_ID],
    }).toEqual({ run: 'run-1', node: '$/0/body/0' });
  });

  it('propagates across async boundaries', async () => {
    await withRunTelemetryContext('run-1', async () => {
      await Promise.resolve();
      trace.getTracer('test').startSpan('after-await').end();
    });

    expect(spanExporter.getFinishedSpans()[0].attributes[ATTR_NOEMATA_RUN_ID]).toBe('run-1');
  });
});
