import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ATTR_NOEMATA_COMPONENT } from '../semconv.ts';
import {
  activeComponent,
  ComponentLogRecordProcessor,
  withComponentContext,
} from './component_context.ts';
import { NodeContextSpanProcessor } from './node_context.ts';
import { withActiveSpan } from './with_active_span.ts';

const spans = new InMemorySpanExporter();
const logRecords = new InMemoryLogRecordExporter();
const contextManager = new AsyncLocalStorageContextManager();

beforeEach(() => {
  contextManager.enable();
  context.setGlobalContextManager(contextManager);
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({
      spanProcessors: [new NodeContextSpanProcessor(), new SimpleSpanProcessor(spans)],
    }),
  );
  logs.setGlobalLoggerProvider(
    new LoggerProvider({
      processors: [
        new ComponentLogRecordProcessor(),
        new SimpleLogRecordProcessor({ exporter: logRecords }),
      ],
    }),
  );
});

afterEach(() => {
  spans.reset();
  logRecords.reset();
  trace.disable();
  logs.disable();
  context.disable();
  contextManager.disable();
});

describe('withComponentContext', () => {
  it('stamps every span and log record started under it', async () => {
    await withComponentContext('scheduler', async () => {
      await withActiveSpan('outer', async () => {
        await Promise.resolve();
        withActiveSpan('inner', () => {
          logs.getLogger('test').emit({ body: 'hello' });
        });
      });
    });

    expect(
      spans.getFinishedSpans().map((span) => [span.name, span.attributes[ATTR_NOEMATA_COMPONENT]]),
    ).toEqual([
      ['inner', 'scheduler'],
      ['outer', 'scheduler'],
    ]);
    expect(logRecords.getFinishedLogRecords()[0]!.attributes[ATTR_NOEMATA_COMPONENT]).toBe(
      'scheduler',
    );
  });

  it('a child inherits the component its parent span was stamped with', () => {
    // The HTTP server span is stamped `api` at start with no ambient key; the
    // statements under it must still attribute.
    withActiveSpan('request', { attributes: { [ATTR_NOEMATA_COMPONENT]: 'api' } }, () => {
      expect(activeComponent()).toBe('api');
      withActiveSpan('statement', () => {
        expect(activeComponent()).toBe('api');
      });
    });

    expect(spans.getFinishedSpans().map((span) => span.attributes[ATTR_NOEMATA_COMPONENT])).toEqual(
      ['api', 'api'],
    );
  });

  it('prefers the ambient key to an inherited stamp and allows nested overrides', () => {
    withActiveSpan('request', { attributes: { [ATTR_NOEMATA_COMPONENT]: 'api' } }, () => {
      withComponentContext('workflow', () => {
        expect(activeComponent()).toBe('workflow');
        withActiveSpan('run', () => {
          withComponentContext('scheduler', () => {
            expect(activeComponent()).toBe('scheduler');
          });
        });
      });
    });

    expect(
      spans.getFinishedSpans().map((span) => [span.name, span.attributes[ATTR_NOEMATA_COMPONENT]]),
    ).toEqual([
      ['run', 'workflow'],
      ['request', 'api'],
    ]);
  });

  it('is undefined outside any component', () => {
    expect(activeComponent()).toBeUndefined();
    withActiveSpan('plain', () => {
      expect(activeComponent()).toBeUndefined();
    });
    expect(spans.getFinishedSpans()[0]!.attributes[ATTR_NOEMATA_COMPONENT]).toBeUndefined();
  });
});
