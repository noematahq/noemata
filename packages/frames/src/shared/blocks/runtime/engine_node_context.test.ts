import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { NodeContextSpanProcessor } from '@noemata/telemetry';
import { ATTR_NOEMATA_NODE_ID, ATTR_NOEMATA_NODE_PATH } from '@noemata/telemetry/semconv';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useDeclaredId } from './hooks/use_declared_id.ts';

describe('Engine node telemetry context', () => {
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    // Another file in this worker may have registered globals via
    // `initBrowserTelemetry` (first-write-wins); clear them so ours land.
    trace.disable();
    context.disable();

    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    exporter = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({
        spanProcessors: [new NodeContextSpanProcessor(), new SimpleSpanProcessor(exporter)],
      }),
    );
  });

  afterEach(() => {
    trace.disable();
    context.disable();
  });

  test('spans started inside a reducer cycle carry the node id', async () => {
    const engine = await createPreloadedEngine({
      '@block/traced': () => {
        trace.getTracer('test').startSpan('in-reducer').end();
        return null;
      },
    });
    await renderAndSettle(engine, { '@block/traced': {} });

    const spans = exporter.getFinishedSpans().filter((s) => s.name === 'in-reducer');
    expect(spans).toHaveLength(1);
    expect(spans[0].attributes[ATTR_NOEMATA_NODE_ID]).toBe('$/0');

    engine.dispose();
  });

  test('a span started after the declaring cycle carries the readable path', async () => {
    const engine = await createPreloadedEngine({
      '@block/traced': (props) => {
        useDeclaredId((props as { id?: string }).id);
        trace.getTracer('test').startSpan('in-reducer').end();
        return null;
      },
    });
    // The first cycle is what registers the alias, so its span's path is the
    // position; the second render sees the alias.
    await renderAndSettle(engine, { '@block/traced': { id: 'token_cost', revision: 1 } });
    await renderAndSettle(engine, { '@block/traced': { id: 'token_cost', revision: 2 } });

    const paths = exporter
      .getFinishedSpans()
      .filter((s) => s.name === 'in-reducer')
      .map((s) => s.attributes[ATTR_NOEMATA_NODE_PATH]);
    expect(paths).toEqual(['$/0', 'token_cost']);

    engine.dispose();
  });

  test('the stamped id resolves to the declared-id alias at read time', async () => {
    const engine = await createPreloadedEngine({
      '@block/traced': (props) => {
        useDeclaredId((props as { id?: string }).id);
        trace.getTracer('test').startSpan('in-aliased-reducer').end();
        return null;
      },
    });
    await renderAndSettle(engine, { '@block/traced': { id: 'token_cost' } });

    // The span is stamped with the positional id — the declared-id alias
    // registers only after the first cycle — and the readable translation
    // happens where the spans are consumed.
    const spans = exporter.getFinishedSpans().filter((s) => s.name === 'in-aliased-reducer');
    expect(spans).toHaveLength(1);
    const nodeId = spans[0].attributes[ATTR_NOEMATA_NODE_ID];
    expect(nodeId).toBe('$/0');
    expect(engine.readableNodeId(nodeId as string)).toBe('token_cost');

    engine.dispose();
  });
});
