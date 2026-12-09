import { context, SpanStatusCode, trace, type Span } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ATTR_NOEMATA_DB_CACHE } from '../semconv.ts';
import { ExportElisionSpanProcessor, IN_MEMORY_EXPORT_MIN_DURATION_MS } from './export_elision.ts';

let exporter: InMemorySpanExporter;
let provider: BasicTracerProvider;

beforeEach(() => {
  exporter = new InMemorySpanExporter();
  provider = new BasicTracerProvider({
    spanProcessors: [new ExportElisionSpanProcessor(new SimpleSpanProcessor(exporter))],
  });
});

afterEach(async () => {
  await provider.shutdown();
});

const START = 1_000;
const tracer = () => provider.getTracer('test');

/** A span starting at `START`, optionally under `parent`. */
function start(name: string, parent?: Span): Span {
  const ctx = parent ? trace.setSpan(context.active(), parent) : context.active();
  return tracer().startSpan(name, { startTime: START }, ctx);
}

function exported(): string[] {
  return exporter.getFinishedSpans().map((span) => span.name);
}

describe('ExportElisionSpanProcessor', () => {
  it('drops a query the cache served and keeps one the database ran', () => {
    for (const cache of ['miss', 'bypass', 'hit', 'shared']) {
      const span = start(`SELECT ${cache}`);
      span.setAttribute(ATTR_NOEMATA_DB_CACHE, cache);
      span.end(START + 5);
    }
    start('frame.render').end(START + 5);

    expect(exported()).toEqual(['SELECT miss', 'SELECT bypass', 'frame.render']);
  });

  it('drops a fast in-memory query together with the worker tasks under it', () => {
    const fast = start('noemata.in_memory_query');
    fast.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory');
    start('worker.task', fast).end(START + 3);
    fast.end(START + IN_MEMORY_EXPORT_MIN_DURATION_MS - 1);

    const slow = start('noemata.in_memory_query');
    slow.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory');
    const task = start('worker.task', slow);
    task.setAttribute('slow', true);
    task.end(START + 40);
    slow.end(START + IN_MEMORY_EXPORT_MIN_DURATION_MS);

    expect(
      exporter.getFinishedSpans().map((span) => [span.name, span.attributes.slow ?? false]),
    ).toEqual([
      ['worker.task', true],
      ['noemata.in_memory_query', false],
    ]);
  });

  it('keeps a failed span however fast it was, with the spans under it', () => {
    const failed = start('noemata.in_memory_query');
    failed.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory');
    const task = start('worker.task', failed);
    task.setStatus({ code: SpanStatusCode.ERROR });
    task.end(START + 2);
    failed.setStatus({ code: SpanStatusCode.ERROR });
    failed.end(START + 3);

    const cached = start('SELECT');
    cached.setAttribute(ATTR_NOEMATA_DB_CACHE, 'hit');
    cached.setStatus({ code: SpanStatusCode.ERROR });
    cached.end(START + 1);

    expect(exported()).toEqual(['worker.task', 'noemata.in_memory_query', 'SELECT']);
  });

  it('keeps a refused in-memory query, which carries no cache state', () => {
    const refused = start('noemata.in_memory_query');
    start('worker.task', refused).end(START + 1);
    refused.end(START + 1);

    expect(exported()).toEqual(['worker.task', 'noemata.in_memory_query']);
  });

  it('applies the decision to a descendant that ends after its in-memory query', () => {
    const dropped = start('noemata.in_memory_query');
    dropped.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory');
    const orphan = start('worker.task dropped', dropped);
    dropped.end(START + 1);
    orphan.end(START + 2);

    const kept = start('noemata.in_memory_query');
    kept.setAttribute(ATTR_NOEMATA_DB_CACHE, 'memory');
    const late = start('worker.task kept', kept);
    kept.end(START + 100);
    late.end(START + 101);

    expect(exported()).toEqual(['noemata.in_memory_query', 'worker.task kept']);
  });
});
