import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUERY_KIND_HEADER, type DBWork } from '@noemata/std/db_work.ts';
import { ATTR_NOEMATA_DB_QUERY_ID } from '@noemata/telemetry/semconv';
import { ClickHouseClientDispatch } from './client_dispatch.ts';
import { createRequestLimiter } from './request_limiter.ts';
import type { DispatchClient } from './client_dispatch.ts';

/** A client whose `exec` records its params and resolves with an empty stream. */
function recordingClient() {
  const exec = vi.fn(
    async (_params: {
      http_headers: Record<string, string>;
      query_id: string;
      clickhouse_settings: { log_comment: string };
    }) => ({
      stream: (async function* () {})(),
      query_id: 'q',
      response_headers: {},
    }),
  );
  const query = vi.fn(async (_params: { http_headers: Record<string, string> }) => ({
    json: async () => [],
  }));
  return { client: { exec, query } as unknown as DispatchClient<AsyncIterable<Uint8Array>>, exec };
}

const never = new AbortController().signal;

describe('ClickHouseClientDispatch', () => {
  it('names the work on the wire, so a relaying hop can schedule on it', async () => {
    const { client, exec } = recordingClient();
    const dispatch = new ClickHouseClientDispatch(client, undefined);

    await dispatch.exec({ query: 'SELECT 1' }, { kind: 'autocomplete' }, never);

    expect(exec.mock.calls[0]![0].http_headers[QUERY_KIND_HEADER]).toBe('autocomplete');
  });

  it('chooses the query id and tags the statement for the server log', async () => {
    const { client, exec } = recordingClient();
    const dispatch = new ClickHouseClientDispatch(client, undefined);

    await dispatch.exec({ query: 'SELECT 1' }, { kind: 'workflow' }, never);

    const sent = exec.mock.calls[0]![0];
    expect(sent.query_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(sent.clickhouse_settings.log_comment)).toMatchObject({
      app: 'noemata',
      kind: 'workflow',
    });
  });

  it('reports the headers it sent, for the result table s provenance', async () => {
    const { client } = recordingClient();
    const dispatch = new ClickHouseClientDispatch(client, undefined);

    const result = await dispatch.exec({ query: 'SELECT 1' }, { kind: 'panel' }, never);

    expect(result.request_headers[QUERY_KIND_HEADER]).toBe('panel');
  });

  it('spends the budget on queued work and exempts interactive work', async () => {
    // One permit, held by a panel query that never resolves. A second panel
    // query waits behind it; an autocomplete lookup goes straight out — the
    // whole point of the exemption.
    const started: string[] = [];
    const client = {
      exec: vi.fn(async (params: { query: string }) => {
        started.push(params.query);
        return new Promise<never>(() => {});
      }),
      query: vi.fn(),
    } as unknown as DispatchClient<AsyncIterable<Uint8Array>>;
    const dispatch = new ClickHouseClientDispatch(client, createRequestLimiter(1));

    const send = (query: string, work: DBWork) => {
      void dispatch.exec({ query }, work, never).catch(() => {});
    };
    send('panel-1', { kind: 'panel' });
    send('panel-2', { kind: 'panel' });
    send('typing', { kind: 'autocomplete' });
    await Promise.resolve();
    await Promise.resolve();

    expect(started).toEqual(['panel-1', 'typing']);
  });
});

describe('ClickHouseClientDispatch — query id on the span', () => {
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

  it('stamps it before sending, so a statement that fails keeps it', async () => {
    // The statement fails, so nothing comes back to read an id off.
    const client = {
      exec: vi.fn(async () => {
        throw new Error('The user aborted a request.');
      }),
      query: vi.fn(),
    } as unknown as DispatchClient<AsyncIterable<Uint8Array>>;
    const dispatch = new ClickHouseClientDispatch(client, undefined);

    const span = trace.getTracer('test').startSpan('SELECT');
    await context.with(trace.setSpan(context.active(), span), async () => {
      await expect(
        dispatch.exec({ query: 'SELECT 1' }, { kind: 'panel' }, never),
      ).rejects.toThrow();
    });
    span.end();

    expect(exporter.getFinishedSpans()[0]!.attributes[ATTR_NOEMATA_DB_QUERY_ID]).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });
});
