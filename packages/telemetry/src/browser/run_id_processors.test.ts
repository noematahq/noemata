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
import { describe, expect, it } from 'vitest';
import { ATTR_NOEMATA_RUN_ID } from '../shared/semconv.ts';
import { RunIdLogRecordProcessor, RunIdSpanProcessor } from './run_id_processors.ts';

describe('run id processors', () => {
  it('stamps the run id current when each span starts', () => {
    const run: { id: string | undefined } = { id: undefined };
    const exporter = new InMemorySpanExporter();
    const tracer = new BasicTracerProvider({
      spanProcessors: [new RunIdSpanProcessor(() => run.id), new SimpleSpanProcessor(exporter)],
    }).getTracer('test');

    tracer.startSpan('before').end();
    run.id = 'run-1';
    tracer.startSpan('first').end();
    run.id = 'run-2';
    tracer.startSpan('second').end();

    expect(
      exporter.getFinishedSpans().map((span) => [span.name, span.attributes[ATTR_NOEMATA_RUN_ID]]),
    ).toEqual([
      ['before', undefined],
      ['first', 'run-1'],
      ['second', 'run-2'],
    ]);
  });

  it('stamps the run id before the exporting processor receives a log record', () => {
    const run: { id: string | undefined } = { id: undefined };
    const exporter = new InMemoryLogRecordExporter();
    const logger = new LoggerProvider({
      processors: [
        new RunIdLogRecordProcessor(() => run.id),
        new SimpleLogRecordProcessor({ exporter: exporter }),
      ],
    }).getLogger('test');

    logger.emit({ body: 'before' });
    run.id = 'run-1';
    logger.emit({ body: 'during' });

    expect(
      exporter
        .getFinishedLogRecords()
        .map((record) => [record.body, record.attributes[ATTR_NOEMATA_RUN_ID]]),
    ).toEqual([
      ['before', undefined],
      ['during', 'run-1'],
    ]);
  });
});
