import { SpanStatusCode, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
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
import { firstValueFrom, Observable, of, Subject, take, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { abortError } from '@noemata/std/abort.ts';
import { ATTR_NOEMATA_CANCELLED } from '../semconv.ts';
import { withActiveSpan } from './with_active_span.ts';

describe('withActiveSpan', () => {
  it('handles synchronous return values', () => {
    const result = withActiveSpan('sync-test', () => {
      return 42;
    });
    expect(result).toBe(42);
  });

  it('handles synchronous errors', () => {
    expect(() =>
      withActiveSpan('sync-error', () => {
        throw new Error('sync failure');
      }),
    ).toThrow('sync failure');
  });

  it('handles promise resolution', async () => {
    const result = await withActiveSpan('async-test', async () => {
      return 'async-result';
    });
    expect(result).toBe('async-result');
  });

  it('handles promise rejection', async () => {
    await expect(
      withActiveSpan('async-error', async () => {
        throw new Error('async failure');
      }),
    ).rejects.toThrow('async failure');
  });

  it('handles observable completion', async () => {
    const result$ = withActiveSpan('obs-test', () => {
      return of(1, 2, 3);
    });
    expect(result$).toBeInstanceOf(Observable);

    const values: number[] = [];
    await new Promise<void>((resolve) => {
      result$.subscribe({
        next: (v) => values.push(v),
        complete: () => resolve(),
      });
    });
    expect(values).toEqual([1, 2, 3]);
  });

  it('handles observable errors', async () => {
    const result$ = withActiveSpan('obs-error', () => {
      return throwError(() => new Error('obs failure'));
    });
    expect(result$).toBeInstanceOf(Observable);

    await expect(firstValueFrom(result$)).rejects.toThrow('obs failure');
  });

  it('accepts custom span options', () => {
    const result = withActiveSpan(
      'opts-test',
      { attributes: { 'custom.attr': 'value' } },
      () => 'with-opts',
    );
    expect(result).toBe('with-opts');
  });
});

describe('withActiveSpan exception logging', () => {
  afterEach(() => {
    logs.disable();
  });

  it('emits a single exception log when one error unwinds through nested spans', () => {
    const exporter = new InMemoryLogRecordExporter();
    const provider = new LoggerProvider({
      processors: [new SimpleLogRecordProcessor({ exporter: exporter })],
    });
    logs.setGlobalLoggerProvider(provider);

    const error = new Error('boom');
    expect(() =>
      withActiveSpan('outer', () =>
        withActiveSpan('inner', () => {
          throw error;
        }),
      ),
    ).toThrow('boom');

    const records = exporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0].body).toBe('boom');
  });
});

describe('withActiveSpan cancellation', () => {
  let spanExporter: InMemorySpanExporter;
  let logExporter: InMemoryLogRecordExporter;

  beforeEach(() => {
    spanExporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spanExporter)] }),
    );
    logExporter = new InMemoryLogRecordExporter();
    logs.setGlobalLoggerProvider(
      new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: logExporter })] }),
    );
  });

  afterEach(() => {
    trace.disable();
    logs.disable();
  });

  function finishedSpan(name: string) {
    const spans = spanExporter.getFinishedSpans().filter((s) => s.name === name);
    expect(spans).toHaveLength(1);
    return spans[0];
  }

  it('marks a promise rejected with AbortError cancelled, without an exception log', async () => {
    await expect(
      withActiveSpan('aborted-promise', async () => {
        throw abortError();
      }),
    ).rejects.toThrow('Aborted');

    const span = finishedSpan('aborted-promise');
    expect(span.attributes[ATTR_NOEMATA_CANCELLED]).toBe(true);
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    expect(logExporter.getFinishedLogRecords()).toHaveLength(0);
  });

  it('marks an observable erroring with AbortError cancelled, without an exception log', async () => {
    const result$ = withActiveSpan('aborted-observable', () => throwError(() => abortError()));
    await expect(firstValueFrom(result$)).rejects.toThrow('Aborted');

    const span = finishedSpan('aborted-observable');
    expect(span.attributes[ATTR_NOEMATA_CANCELLED]).toBe(true);
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    expect(logExporter.getFinishedLogRecords()).toHaveLength(0);
  });

  it('ends a span cancelled when the consumer unsubscribes before any value', () => {
    const source = new Subject<number>();
    const result$ = withActiveSpan('unsubscribed', () => source.asObservable());

    const subscription = result$.subscribe();
    expect(spanExporter.getFinishedSpans()).toHaveLength(0);
    subscription.unsubscribe();

    const span = finishedSpan('unsubscribed');
    expect(span.attributes[ATTR_NOEMATA_CANCELLED]).toBe(true);
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
  });

  it('ends a span OK when the consumer unsubscribes after taking a value', () => {
    const source = new Subject<number>();
    const result$ = withActiveSpan('take-one', () => source.asObservable());

    const values: number[] = [];
    result$.pipe(take(1)).subscribe((v) => values.push(v));
    source.next(42);

    expect(values).toEqual([42]);
    const span = finishedSpan('take-one');
    expect(span.status.code).toBe(SpanStatusCode.OK);
    expect(span.attributes[ATTR_NOEMATA_CANCELLED]).toBeUndefined();
  });

  it('still records real failures as ERROR with an exception log', async () => {
    await expect(
      withActiveSpan('failed-promise', async () => {
        throw new Error('real failure');
      }),
    ).rejects.toThrow('real failure');

    const span = finishedSpan('failed-promise');
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(logExporter.getFinishedLogRecords()).toHaveLength(1);
  });

  it('leaves an expected error unreported, and an enclosing span that does not expect it records it', async () => {
    const conflict = new Error('lost race');
    const expectedError = (error: unknown) => error === conflict;
    await expect(
      withActiveSpan('outer', async () =>
        withActiveSpan('inner', { expectedError }, async () => {
          throw conflict;
        }),
      ),
    ).rejects.toBe(conflict);

    expect(finishedSpan('inner').status.code).toBe(SpanStatusCode.UNSET);
    expect(finishedSpan('outer').status.code).toBe(SpanStatusCode.ERROR);
    expect(logExporter.getFinishedLogRecords().map((record) => record.body)).toEqual(['lost race']);
  });
});
