import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ATTR_NOEMATA_DB_QUERY_ID } from '../semconv.ts';
import { dbStatementTags } from './db_statement_tags.ts';

describe('dbStatementTags', () => {
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }),
    );
  });

  afterEach(() => {
    trace.disable();
    context.disable();
  });

  it('stamps the query id before the statement returns', () => {
    const tracer = trace.getTracer('test');
    const span = tracer.startSpan('SELECT');
    const tags = context.with(trace.setSpan(context.active(), span), () =>
      dbStatementTags({ kind: 'panel' }),
    );
    // The statement is abandoned: no response, so nothing to lift an id off.
    span.end();

    const [recorded] = exporter.getFinishedSpans();
    expect(recorded.attributes[ATTR_NOEMATA_DB_QUERY_ID]).toBe(tags.queryId);
    expect(tags.queryId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('is a no-op on the span when no span is active', () => {
    expect(() => dbStatementTags({ kind: 'panel' })).not.toThrow();
    expect(exporter.getFinishedSpans()).toEqual([]);
  });

  it('gives each statement its own id', () => {
    expect(dbStatementTags({ kind: 'panel' }).queryId).not.toBe(
      dbStatementTags({ kind: 'panel' }).queryId,
    );
  });
});
