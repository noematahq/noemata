import { createServer } from 'node:http';
import { once } from 'node:events';
import { context, trace, TraceFlags } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import type { WorkerKindConfig } from '@noemata/workers/worker_pool_types.ts';
import { createSQLWorker } from '@noemata/frames/shared/db/create_sql_worker.ts';
import { resultTable } from '@noemata/frames/shared/db/testing/result_table.ts';
import { publishBoundInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { DeferredArrow } from '@noemata/table/deferred_arrow.ts';
import { encodeSQLTable, sqlTablePacket } from '@noemata/frames/shared/db/sql_worker_codec.ts';
import { createEmitProjection } from '@noemata/frames/shared/effects/emit_batch.ts';
import { planEmit } from '@noemata/frames/shared/effects/emit_plan.ts';
import { materializeEmitBatch } from '@noemata/frames/shared/effects/emit_records.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { createTelemetryWorker } from './create_telemetry_worker.ts';
import { createWorkflowEventEmitter } from './workflow_event_emitter.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
  context.disable();
  vi.restoreAllMocks();
});

async function setup(enabled: boolean, kinds: Record<string, WorkerKindConfig> = {}) {
  const received: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    received.push(JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>);
    response.writeHead(200).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP listener');
  }
  const lifetime = new AbortController();
  const manager = new WorkerPoolManager(
    { enabled, kinds: { ...kinds, telemetry: { min_threads: 1, ...kinds.telemetry } } },
    { backend: nativeWorkerBackend, signal: lifetime.signal, resources: () => null },
  );
  const worker = createTelemetryWorker(manager, {
    filename: new URL('./telemetry_worker.ts', import.meta.url),
  });
  const warnings: unknown[] = [];
  const emitter = createWorkflowEventEmitter({
    upstream: `http://127.0.0.1:${address.port}`,
    resourceAttributes: { 'service.name': 'test' },
    signal: lifetime.signal,
    worker,
    logger: {
      ...SILENT_LOGGER,
      warn: (...args: unknown[]) => {
        warnings.push(args);
      },
    },
  });
  cleanup.push(async () => {
    await emitter.close();
    lifetime.abort();
    await manager.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return { emitter, received, warnings, manager, signal: lifetime.signal };
}

it.each([
  { sql: false, telemetry: false },
  { sql: true, telemetry: false },
  { sql: false, telemetry: true },
  { sql: true, telemetry: true },
])('delivers SQL projections with sql=$sql telemetry=$telemetry', async ({ sql, telemetry }) => {
  const { emitter, received, warnings, manager, signal } = await setup(true, {
    sql: { enabled: sql },
    telemetry: { enabled: telemetry },
  });
  const execute = createSQLWorker(manager, {
    filename: new URL(import.meta.resolve('@noemata/frames/server/db/sql_worker.ts')),
    inlineBelowCells: 0,
    arena: null,
  });
  const plan = planEmit({ log: { body: { identifier: 'message' } } });
  const child = plan.children[0]!;
  if (!('log' in child) || child.log.body === null || !('alias' in child.log.body)) {
    throw new Error('Expected a body projection');
  }
  const source = { database: { query: { executed: 'original query' } } };
  const original = Table.fromArrays({
    message: Array.from({ length: 10_000 }, () => 'hello'),
  }).withSource(source);
  const execution = execute(
    publishBoundInMemoryPlan({
      source: { external_table: { name: 'input', alias: null } },
      // The slice works on every row, so the plan runs in a SQL worker when there is one.
      operations: [
        { slice: { offset: 0, limit: null } },
        { project: { columns: [{ source: 0, output: child.log.body.alias }] } },
      ],
    }),
    new Map([['input', original]]),
    { signal, lifetime: null, parameters: [] },
  );
  expect(execution.mode).toBe(sql ? 'worker' : 'inline');
  const result = resultTable(await execution.run());
  expect(result.source).toEqual(source);
  const decode = vi.spyOn(DeferredArrow.prototype, 'arrow', 'get');
  emitter.emit({
    projection: createEmitProjection(
      plan.children,
      result,
      {
        runId: 'run',
        stepIndex: 1,
        workflowRef: 'test',
        workflowTitle: 'Test workflow',
        intervalMs: null,
        workflowHash: 'hash',
        workflowFrame: null,
      },
      undefined,
    ),
  });
  await emitter.flush();
  if (telemetry) {
    expect(decode).not.toHaveBeenCalled();
  }
  expect(warnings).toEqual([]);
  expect(JSON.stringify(received).match(/hello/g)).toHaveLength(10_000);
  expect(result.getChild(child.log.body.alias).raw(0)).toBe('hello');
  expect(original.getChild('message').raw(0)).toBe('hello');
});

describe.each([false, true])('telemetry workers enabled: %s', (enabled) => {
  it('carries each queued emission trace and bigint attributes to the collector', async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    const { emitter, received, warnings } = await setup(enabled);
    const plan = planEmit({ log: {} });
    const { records } = materializeEmitBatch({
      projection: createEmitProjection(
        plan.children,
        Table.fromArrays({ value: [1] }),
        {
          runId: 'run',
          stepIndex: 1,
          workflowRef: 'test',
          workflowTitle: 'Test workflow',
          intervalMs: null,
          workflowHash: 'hash',
          workflowFrame: null,
        },
        undefined,
      ),
    });
    for (const id of ['1', '2']) {
      const span = trace.wrapSpanContext({
        traceId: id.repeat(32),
        spanId: id.repeat(16),
        traceFlags: TraceFlags.SAMPLED,
      });
      context.with(trace.setSpan(context.active(), span), () =>
        emitter.emit({
          records: records.map((record) => ({ ...record, attributes: { big: 9007199254740993n } })),
        }),
      );
    }
    await emitter.flush();
    expect(warnings).toEqual([]);
    expect(received).toHaveLength(2);
    for (const [index, id] of ['1', '2'].entries()) {
      const json = JSON.stringify(received[index]);
      expect(json).toContain(`"traceId":"${id.repeat(32)}"`);
      expect(json).toContain(`"spanId":"${id.repeat(16)}"`);
      expect(json).toContain('9007199254740993');
    }
  });
  it('forwards buffers without materializing the producer table and preserves other consumers', async () => {
    const { emitter, received, warnings } = await setup(enabled);
    const plan = planEmit({ log: { body: { identifier: 'message' } } });
    const child = plan.children[0]!;
    if (!('log' in child) || child.log.body === null || !('alias' in child.log.body)) {
      throw new Error('Expected a body projection');
    }
    const original = Table.fromArrays({
      [child.log.body.alias]: Array.from({ length: 10_000 }, (_, index) =>
        index % 2 === 0 ? 'hello' : 'world',
      ),
    });
    const wire = encodeSQLTable(original);
    const deferred = DeferredArrow.fromPacket(sqlTablePacket(wire)!);
    const load = vi.spyOn(deferred, 'arrow', 'get');
    const table = Table.fromDeferredArrow(deferred, {}, {});
    emitter.emit({
      projection: createEmitProjection(
        plan.children,
        table,
        {
          runId: 'run',
          stepIndex: 1,
          workflowRef: 'test',
          workflowTitle: 'Test workflow',
          intervalMs: null,
          workflowHash: 'hash',
          workflowFrame: null,
        },
        undefined,
      ),
    });
    expect(load).not.toHaveBeenCalled();
    await emitter.flush();
    expect(load.mock.calls.length > 0).toBe(!enabled);
    expect(warnings).toEqual([]);
    expect(received).toHaveLength(1);
    const json = JSON.stringify(received);
    expect({ hello: json.match(/hello/g)?.length, world: json.match(/world/g)?.length }).toEqual({
      hello: 5000,
      world: 5000,
    });
    expect(table.toRecords()).toEqual(original.toRecords());
    expect(table.bufferByteLength()).toBeGreaterThan(0);
  });

  it('reports per-row projection errors without rejecting submission or flush', async () => {
    const { emitter, received, warnings } = await setup(enabled);
    const plan = planEmit({
      multi: {
        events: [
          { metric_gauge: { name: 'invalid', value: { identifier: 'value' } } },
          { log: { event_name: 'survivor' } },
        ],
      },
    });
    const child = plan.children[0]!;
    if (!('metric' in child) || child.metric.value === null || !('alias' in child.metric.value)) {
      throw new Error('Expected a metric projection');
    }
    const table = Table.fromArrays({ [child.metric.value.alias]: ['not a number'] });
    expect(() =>
      emitter.emit({
        projection: createEmitProjection(
          plan.children,
          table,
          {
            runId: 'run',
            stepIndex: 1,
            workflowRef: 'test',
            workflowTitle: 'Test workflow',
            intervalMs: null,
            workflowHash: 'hash',
            workflowFrame: null,
          },
          undefined,
        ),
      }),
    ).not.toThrow();
    await emitter.flush();
    expect(received).toHaveLength(1);
    expect(JSON.stringify(received)).toContain('survivor');
    expect(warnings).toHaveLength(1);
    expect(JSON.stringify(warnings)).toContain('projection');
    expect(warnings[0]).toEqual([
      { kind: 'projection', runId: 'run', workflowRef: 'test', stepIndex: 1 },
      expect.stringContaining('invalid'),
    ]);
  });
});
