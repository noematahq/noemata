import { Readable } from 'node:stream';
import { context, metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUERY_KIND_HEADER } from '@noemata/std/db_work.ts';
import {
  NodeContextSpanProcessor,
  resetMeterCache,
  withComponentContext,
} from '@noemata/telemetry';
import { isKeeperConflictError, KEEPER_EXCEPTION } from '../../shared/clickhouse_errors.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { instrumentClickHouseClient } from './instrumented_client.ts';

const spans = new InMemorySpanExporter();
const logRecords = new InMemoryLogRecordExporter();
// Per test: a provider's shutdown stops its exporter for good.
let metricExporter: InMemoryMetricExporter;
let meterProvider: MeterProvider;
const contextManager = new AsyncLocalStorageContextManager();

beforeEach(() => {
  metrics.disable();
  resetMeterCache();
  contextManager.enable();
  context.setGlobalContextManager(contextManager);
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({
      spanProcessors: [new NodeContextSpanProcessor(), new SimpleSpanProcessor(spans)],
    }),
  );
  metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  meterProvider = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({ exporter: metricExporter, exportIntervalMillis: 60_000 }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);
  logs.setGlobalLoggerProvider(
    new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: logRecords })] }),
  );
});

afterEach(async () => {
  spans.reset();
  logRecords.reset();
  logs.disable();
  await meterProvider.shutdown();
  metrics.disable();
  resetMeterCache();
  trace.disable();
  context.disable();
  contextManager.disable();
});

const SUMMARY = {
  'x-clickhouse-summary': JSON.stringify({
    read_rows: '10',
    read_bytes: '2048',
    written_rows: '0',
    written_bytes: '0',
    result_rows: '2',
    result_bytes: '64',
    elapsed_ns: '5000000',
    memory_usage: '1024',
  }),
};

interface SentParams {
  query_id: string;
  clickhouse_settings: { log_comment: string };
  http_headers: Record<string, string>;
}

/** A driver whose `query` streams two JSONEachRow rows and records the params it saw. */
function fakeClient() {
  const row = (text: string) => ({ text, json: () => JSON.parse(text) as unknown });
  const query = vi.fn(async (_params: SentParams) => ({
    stream: () => Readable.from([[row('{"a":1}')], [row('{"a":2}')]]),
    text: async () => {
      throw new Error('the wrapper must read the rows through the stream');
    },
    json: async () => {
      throw new Error('the wrapper must read the rows through the stream');
    },
    response_headers: SUMMARY,
    query_id: 'server-echo',
  }));
  const insert = vi.fn(async () => ({
    executed: true,
    query_id: 'q',
    response_headers: {
      'x-clickhouse-summary': JSON.stringify({ written_rows: '3', written_bytes: '300' }),
    },
  }));
  const client = { query, insert } as unknown as ClickHouseClientLike;
  return { client, query, insert };
}

async function metricPoints() {
  await meterProvider.forceFlush();
  return Object.fromEntries(
    metricExporter
      .getMetrics()
      .flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics))
      .map((metric) => [
        metric.descriptor.name,
        metric.dataPoints.map((point) => ({
          attributes: point.attributes,
          value: typeof point.value === 'number' ? point.value : point.value.count,
        })),
      ]),
  );
}

describe('instrumentClickHouseClient', () => {
  it('spans a query with the statement, the tag, the summary, and the measured response', async () => {
    const { client, query } = fakeClient();
    const instrumented = instrumentClickHouseClient(client, {
      work: { kind: 'file_store' },
      database: 'db',
    });

    const rows = await withComponentContext('scheduler', async () => {
      const result = await instrumented.query({
        query: 'SELECT a FROM t WHERE x = {x:String}',
        query_params: { x: 'value' },
        format: 'JSONEachRow',
      });
      return result.json();
    });

    expect(rows).toEqual([{ a: 1 }, { a: 2 }]);

    const sent = query.mock.calls[0]![0];
    expect(sent.query_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(sent.clickhouse_settings.log_comment)).toMatchObject({
      app: 'noemata',
      component: 'scheduler',
      kind: 'file_store',
    });
    expect(sent.http_headers[QUERY_KIND_HEADER]).toBe('file_store');

    const [span] = spans.getFinishedSpans();
    expect(span!.name).toBe('SELECT');
    expect(span!.attributes).toMatchObject({
      'db.system.name': 'clickhouse',
      'db.namespace': 'db',
      'db.operation.name': 'SELECT',
      'db.query.text': 'SELECT a FROM t WHERE x = {x:String}',
      'noemata.db.query_kind': 'file_store',
      'noemata.db.work_class': 'foreground',
      'noemata.component': 'scheduler',
      'noemata.db.query_id': sent.query_id,
      'noemata.db.request.bytes': 36,
      'noemata.db.response.bytes': 16,
      'db.response.returned_rows': 2,
      'noemata.db.read_rows': 10,
      'noemata.db.read_bytes': 2048,
      'noemata.db.result_bytes': 64,
      'noemata.db.server_elapsed_s': 0.005,
      'noemata.db.memory_usage': 1024,
    });

    const points = await metricPoints();
    const labels = {
      'db.system.name': 'clickhouse',
      'db.operation.name': 'SELECT',
      'noemata.db.query_kind': 'file_store',
      'noemata.component': 'scheduler',
    };
    expect(points['db.client.operation.count']).toEqual([{ attributes: labels, value: 1 }]);
    expect(points['noemata.db.client.request.bytes']).toEqual([{ attributes: labels, value: 36 }]);
    expect(points['noemata.db.client.response.bytes']).toEqual([{ attributes: labels, value: 16 }]);
    expect(points['noemata.db.server.read.bytes']).toEqual([{ attributes: labels, value: 2048 }]);
    expect(points['noemata.db.server.duration']).toEqual([{ attributes: labels, value: 0.005 }]);
  });

  it('spans an insert as INSERT with the written summary', async () => {
    const { client } = fakeClient();
    const instrumented = instrumentClickHouseClient(client, {
      work: { kind: 'file_store' },
      database: 'db',
    });

    await instrumented.insert({ table: 'db.t', format: 'JSONEachRow', values: [{ a: 1 }] });

    const [span] = spans.getFinishedSpans();
    expect(span!.name).toBe('INSERT');
    expect(span!.attributes).toMatchObject({
      'db.query.text': 'INSERT INTO db.t FORMAT JSONEachRow',
      // The statement header alone; the driver encodes rows format-specifically.
      'noemata.db.request.bytes': 35,
      'noemata.db.written_rows': 3,
      'noemata.db.written_bytes': 300,
    });
    const points = await metricPoints();
    expect(points['noemata.db.server.written.bytes']![0]!.value).toBe(300);
  });

  it('records a failure once, with its type on the metrics and the span', async () => {
    const query = vi.fn(async () => {
      throw new TypeError('boom');
    });
    const instrumented = instrumentClickHouseClient({ query } as unknown as ClickHouseClientLike, {
      work: { kind: 'coordination' },
      database: 'db',
    });

    await expect(instrumented.query({ query: 'SELECT 1', format: 'JSONEachRow' })).rejects.toThrow(
      'boom',
    );

    expect(spans.getFinishedSpans()[0]!.status.code).toBe(2);
    const points = await metricPoints();
    expect(points['db.client.operation.count']![0]!.attributes['error.type']).toBe('TypeError');
  });

  it('records an expected error without error status or exception log, and a real one as a failure', async () => {
    class ClickHouseError extends Error {
      readonly code: string;
      constructor(message: string, code: string) {
        super(message);
        this.name = 'ClickHouseError';
        this.code = code;
      }
    }
    const badVersion = new ClickHouseError(
      'Transaction failed (Bad version): Op #0, path: /keeper_map/noemata/data/a',
      KEEPER_EXCEPTION,
    );
    const sessionExpired = new ClickHouseError(
      'Coordination error: Session expired',
      KEEPER_EXCEPTION,
    );
    const command = vi.fn<(params: { query: string }) => Promise<never>>();
    command.mockRejectedValueOnce(badVersion).mockRejectedValueOnce(sessionExpired);
    const instrumented = instrumentClickHouseClient(
      { command } as unknown as ClickHouseClientLike,
      { work: { kind: 'coordination' }, database: 'db', expectedError: isKeeperConflictError },
    );
    const update = { query: 'ALTER TABLE t UPDATE value = 1 WHERE key = 1' };

    await expect(instrumented.command(update)).rejects.toBe(badVersion);
    await expect(instrumented.command(update)).rejects.toBe(sessionExpired);

    expect(
      spans.getFinishedSpans().map((span) => ({
        status: span.status.code,
        errorType: span.attributes['error.type'],
      })),
    ).toEqual([
      { status: SpanStatusCode.UNSET, errorType: 'ClickHouseError' },
      { status: SpanStatusCode.ERROR, errorType: 'ClickHouseError' },
    ]);
    expect(
      logRecords
        .getFinishedLogRecords()
        .map((record) => ({ severity: record.severityText, body: record.body })),
    ).toEqual([{ severity: 'ERROR', body: 'Coordination error: Session expired' }]);
    const points = await metricPoints();
    expect(points['db.client.operation.count']).toEqual([
      expect.objectContaining({
        attributes: expect.objectContaining({ 'error.type': 'ClickHouseError' }),
        value: 2,
      }),
    ]);
  });
});
