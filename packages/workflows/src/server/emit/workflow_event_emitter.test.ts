import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  EffectEmitLogRecord,
  EffectEmitRecord,
} from '@noemata/frames/shared/effects/trigger_context.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { getMeter } from '@noemata/telemetry';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { toExportLogsRequest } from './otlp_logs_json.ts';
import { createWorkflowEventEmitter as createEmitter } from './workflow_event_emitter.ts';
import type {
  WorkflowEventEmitter,
  WorkflowEventEmitterOptions,
} from './workflow_event_emitter.ts';

vi.hoisted(() => vi.resetModules());

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

const emitters: WorkflowEventEmitter[] = [];
const metricRecords = vi.hoisted(
  () => [] as { name: string; value: number; attributes: unknown }[],
);
vi.mock('@noemata/telemetry', async (importOriginal) => {
  const original = await importOriginal<{ getMeter: typeof getMeter }>();
  return {
    ...original,
    getMeter: (scope: string) => {
      const meter = original.getMeter(scope);
      return {
        ...meter,
        counter: (...args: Parameters<typeof meter.counter>) => {
          const counter = meter.counter(...args);
          return {
            ...counter,
            add: (...values: Parameters<typeof counter.add>) => {
              metricRecords.push({ name: args[0], value: values[0], attributes: values[1] });
              counter.add(...values);
            },
          };
        },
      };
    },
  };
});
afterEach(async () => {
  await Promise.all(emitters.splice(0).map((emitter) => emitter.close()));
  metricRecords.length = 0;
});

function createWorkflowEventEmitter(
  options: WorkflowEventEmitterOptions,
): Omit<WorkflowEventEmitter, 'emit'> & { emit: (records: EffectEmitRecord[]) => void } {
  const emitter = createEmitter(options);
  emitters.push(emitter);
  return { ...emitter, emit: (records) => emitter.emit({ records }) };
}

function record(overrides: Partial<EffectEmitLogRecord> = {}): EffectEmitLogRecord {
  return {
    signal: 'log',
    eventName: 'noemata.alert',
    eventId: 'evt-1',
    timestamp: 1_700_000_000_000,
    occurrence: '2026-08-31T12:05:00.000Z',
    severity: 'warn',
    body: null,
    attributes: { 'alert.kind': 'fired', 'alert.value': 0.12 },
    resourceAttributes: null,
    runId: 'run-1',
    stepIndex: 3,
    workflowRef: '@frames/detectors.workflows.json#error_rate',
    workflowTitle: 'Test workflow',
    intervalMs: null,
    workflowHash: 'h'.repeat(64),
    workflowFrame: null,
    ...overrides,
  };
}

function makeLogger() {
  const warnings: unknown[] = [];
  const logger: Logger = {
    ...SILENT_LOGGER,
    warn: (...args: unknown[]) => {
      warnings.push(args);
    },
    child: () => logger,
  };
  return { logger, warnings };
}

const EXPORT_OPTIONS = {
  defaultResource: { 'service.name': 'noemata-server', 'service.version': '1.2.3' },
  scopeVersion: '1.2.3',
};

type Request = {
  resourceLogs: Array<{
    resource: { attributes: Array<{ key: string; value: unknown }> };
    scopeLogs: Array<{
      scope: { name: string; version: string; attributes: Array<{ key: string; value: unknown }> };
      logRecords: Array<Record<string, unknown>>;
    }>;
  }>;
};

function attributeMap(list: Array<{ key: string; value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(list.map((kv) => [kv.key, kv.value]));
}

describe('toExportLogsRequest', () => {
  it('groups by resource then by workflow scope, carrying the workflow identity on the scope', () => {
    const request = toExportLogsRequest(
      [
        record(),
        record({ severity: 'error' }),
        record({ workflowRef: '@frames/detectors.workflows.json#other', stepIndex: 0 }),
        record({ resourceAttributes: { 'service.name': 'checkout' }, body: 'over threshold' }),
      ],
      EXPORT_OPTIONS,
      null,
    ) as Request;

    expect(request.resourceLogs).toHaveLength(2);
    const [server, authored] = request.resourceLogs;

    // Default-resource records carry the server's own identity.
    expect(attributeMap(server!.resource.attributes)).toMatchObject({
      'service.name': { stringValue: 'noemata-server' },
      'telemetry.sdk.name': { stringValue: 'noemata' },
    });
    expect(server!.scopeLogs).toHaveLength(2);
    const [errorRate, other] = server!.scopeLogs;
    expect(errorRate!.scope.name).toBe('noemata.workflows');
    expect(errorRate!.scope.version).toBe('1.2.3');
    expect(attributeMap(errorRate!.scope.attributes)).toEqual({
      'noemata.workflow.ref': { stringValue: '@frames/detectors.workflows.json#error_rate' },
      'noemata.workflow.title': { stringValue: 'Test workflow' },
      'noemata.workflow.step': { doubleValue: 3 },
      'noemata.workflow.hash': { stringValue: 'h'.repeat(64) },
    });
    expect(errorRate!.logRecords).toHaveLength(2);
    expect(other!.logRecords).toHaveLength(1);

    const [first] = errorRate!.logRecords;
    expect(first).toMatchObject({
      timeUnixNano: '1700000000000000000',
      severityNumber: 13,
      severityText: 'WARN',
      eventName: 'noemata.alert',
    });
    // Identity attributes: dedup id, run, and occurrence. There is no `event.name` mirror,
    // and the workflow identity stays on the scope.
    expect(attributeMap(first!.attributes as Array<{ key: string; value: unknown }>)).toEqual({
      'alert.kind': { stringValue: 'fired' },
      'alert.value': { doubleValue: 0.12 },
      'noemata.event.id': { stringValue: 'evt-1' },
      'noemata.workflow.run_id': { stringValue: 'run-1' },
      'noemata.workflow.occurrence': { stringValue: '2026-08-31T12:05:00.000Z' },
    });

    expect(attributeMap(authored!.resource.attributes)).toMatchObject({
      'service.name': { stringValue: 'checkout' },
    });
    expect(authored!.scopeLogs[0]!.logRecords[0]!.body).toEqual({
      stringValue: 'over threshold',
    });
  });

  it('encodes numbers as doubles only and keeps NULL array elements in place', () => {
    const request = toExportLogsRequest(
      [
        record({
          attributes: {
            count: 3,
            values: [0.1, null, 0.3],
            nested: { n: 2 },
          },
        }),
      ],
      EXPORT_OPTIONS,
      null,
    ) as Request;
    const attributes = attributeMap(
      request.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes as Array<{
        key: string;
        value: unknown;
      }>,
    );
    expect(attributes.count).toEqual({ doubleValue: 3 });
    expect(attributes.values).toEqual({
      arrayValue: { values: [{ doubleValue: 0.1 }, {}, { doubleValue: 0.3 }] },
    });
    expect(attributes.nested).toEqual({
      kvlistValue: { values: [{ key: 'n', value: { doubleValue: 2 } }] },
    });
  });

  it('omits the occurrence attribute for a windowless run', () => {
    const request = toExportLogsRequest(
      [record({ occurrence: null })],
      EXPORT_OPTIONS,
      null,
    ) as Request;
    const attributes = attributeMap(
      request.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes as Array<{
        key: string;
        value: unknown;
      }>,
    );
    expect(attributes['noemata.workflow.occurrence']).toBeUndefined();
  });

  it('carries the workflow hash on the scope and the frame stamps on the record', () => {
    const request = toExportLogsRequest(
      [
        record({
          workflowHash: 'a'.repeat(64),
          workflowFrame: { frameId: 'services/checkout', routeId: 'services/{ServiceName}' },
        }),
        record({ workflowHash: 'a'.repeat(64), severity: 'error' }),
      ],
      EXPORT_OPTIONS,
      null,
    ) as Request;
    const [scope] = request.resourceLogs[0]!.scopeLogs;
    expect(request.resourceLogs[0]!.scopeLogs).toHaveLength(1);
    expect(attributeMap(scope!.scope.attributes)).toEqual({
      'noemata.workflow.ref': { stringValue: '@frames/detectors.workflows.json#error_rate' },
      'noemata.workflow.title': { stringValue: 'Test workflow' },
      'noemata.workflow.step': { doubleValue: 3 },
      'noemata.workflow.hash': { stringValue: 'a'.repeat(64) },
    });
    const [stamped, plain] = scope!.logRecords;
    expect(
      attributeMap(stamped!.attributes as Array<{ key: string; value: unknown }>),
    ).toMatchObject({
      'noemata.workflow.frame_id': { stringValue: 'services/checkout' },
      'noemata.workflow.route': { stringValue: 'services/{ServiceName}' },
    });
    const plainAttributes = attributeMap(
      plain!.attributes as Array<{ key: string; value: unknown }>,
    );
    expect(plainAttributes['noemata.workflow.frame_id']).toBeUndefined();
  });
});

describe('createWorkflowEventEmitter', () => {
  it('bounds a stalled worker task from the main-thread delivery lifetime', async () => {
    const lifetime = new AbortController();
    const { logger, warnings } = makeLogger();
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: lifetime.signal,
      deliveryTimeoutMs: 20,
      worker: {
        mode: 'worker',
        full: false,
        run: (_input, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      },
    });
    try {
      emitter.emit([record()]);
      await emitter.flush();
      expect(warnings).toHaveLength(1);
      expect(metricRecords).toContainEqual({
        name: 'noemata.workflow.delivery.failures',
        value: 1,
        attributes: { 'noemata.delivery.failure.kind': 'task' },
      });
    } finally {
      lifetime.abort();
    }
  });
  it('allows garbage collection of the signal after a worker delivery settles', async () => {
    const lifetime = new AbortController();
    const poolLifetime = new AbortController();
    const delivered: WeakRef<AbortSignal>[] = [];
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
      worker: {
        mode: 'worker',
        full: false,
        run: async (_input, { signal }) => {
          // Node 24 retains timeout signals passed to AbortSignal.any.
          // This call represents the worker pool combining the task and pool signals.
          AbortSignal.any([signal, poolLifetime.signal]);
          delivered.push(new WeakRef(signal));
          return { failures: [] };
        },
      },
    });
    try {
      emitter.emit([record()]);
      await emitter.flush();
      // A `WeakRef` keeps its target alive until the job that created it ends.
      await new Promise((resolve) => setImmediate(resolve));
      collectGarbage();
      expect(delivered.map((signal) => signal.deref())).toEqual([undefined]);
    } finally {
      lifetime.abort();
    }
  });
  it('accounts for bigint attributes without losing their precision', async () => {
    const lifetime = new AbortController();
    const { logger, warnings } = makeLogger();
    const posts: string[] = [];
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: lifetime.signal,
      fetchImpl: async (_url, init) => {
        posts.push(String(init?.body));
        return new Response(null);
      },
    });
    try {
      emitter.emit([record({ attributes: { big: 9007199254740993n, nested: [42n] } })]);
      await emitter.flush();
      expect(warnings).toEqual([]);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toContain('9007199254740993');
      expect(posts[0]).toContain('"stringValue":"42"');
    } finally {
      lifetime.abort();
    }
  });
  it.each(['drop_newest', 'drop_oldest'] as const)(
    'never waits for a full queue with %s',
    async (overflow) => {
      const lifetime = new AbortController();
      const { logger, warnings } = makeLogger();
      const posted: string[] = [];
      let release: () => void = () => {};
      const emitter = createWorkflowEventEmitter({
        upstream: 'http://collector:4318',
        resourceAttributes: null,
        logger,
        signal: lifetime.signal,
        queue: { max_pending_batches: 2, overflow },
        fetchImpl: async (_url, init) => {
          posted.push(String(init?.body));
          if (posted.length === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          }
          return new Response(null, { status: 200 });
        },
      });
      try {
        emitter.emit([record({ body: 'first' })]);
        emitter.emit([record({ body: 'second' })]);
        emitter.emit([record({ body: 'third' })]);
        expect(warnings).toHaveLength(1);
        await vi.waitFor(() => expect(posted).toHaveLength(1));
        release();
        await emitter.flush();
        expect(posted).toHaveLength(2);
        expect(posted[1]).toContain(overflow === 'drop_newest' ? 'second' : 'third');
      } finally {
        release();
        lifetime.abort();
      }
    },
  );

  it('bounds shutdown across queued batches and rejects admission after close', async () => {
    const lifetime = new AbortController();
    const { logger, warnings } = makeLogger();
    let posted = 0;
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: lifetime.signal,
      deliveryTimeoutMs: 20,
      fetchImpl: async (_url, init) => {
        posted++;
        await new Promise<void>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), {
            once: true,
          });
        });
        return new Response(null, { status: 200 });
      },
    });
    try {
      for (let i = 0; i < 8; i++) {
        emitter.emit([record()]);
      }
      await emitter.close();
      expect(posted).toBeLessThanOrEqual(2);
      const before = warnings.length;
      emitter.emit([record()]);
      expect(warnings).toHaveLength(before + 1);
    } finally {
      lifetime.abort();
    }
  });

  it('counts UTF-8 body bytes and drops oversized payloads before delivery', () => {
    const lifetime = new AbortController();
    const { logger, warnings } = makeLogger();
    let posted = 0;
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: lifetime.signal,
      queue: { max_pending_bytes: 1 },
      fetchImpl: async () => {
        posted++;
        return new Response(null, { status: 200 });
      },
    });
    try {
      emitter.emit([record({ body: '😀' })]);
      expect(metricRecords).toEqual([
        {
          name: 'noemata.workflow.delivery.dropped.batches',
          value: 1,
          attributes: { 'noemata.delivery.drop.reason': 'oversized' },
        },
        {
          name: 'noemata.workflow.delivery.dropped.records',
          value: 1,
          attributes: { 'noemata.delivery.drop.reason': 'oversized' },
        },
      ]);
      expect({ posted, warnings }).toEqual({
        posted: 0,
        warnings: [[{ reason: 'oversized', count: 1 }, 'Dropping emitted events']],
      });
    } finally {
      lifetime.abort();
    }
  });
  it('posts every record to the collector, and drops them all without one', async () => {
    const posts: Array<{ url: string; body: Request }> = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      posts.push({ url: String(url), body: JSON.parse(String(init?.body)) as Request });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const { logger, warnings } = makeLogger();

    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: EXPORT_OPTIONS.defaultResource,
      logger,
      signal: new AbortController().signal,
      fetchImpl,
    });
    emitter.emit([record(), record({ resourceAttributes: { 'service.name': 'checkout' } })]);
    await emitter.flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe('http://collector:4318/v1/logs');
    // Default-resource records carry the server identity; the scope version is
    // the server version from those same attributes.
    expect(posts[0]!.body.resourceLogs).toHaveLength(2);
    expect(posts[0]!.body.resourceLogs[0]!.scopeLogs[0]!.scope.version).toBe('1.2.3');
    expect(warnings).toHaveLength(0);

    const dropped = createWorkflowEventEmitter({
      upstream: null,
      resourceAttributes: null,
      logger,
      signal: new AbortController().signal,
    });
    dropped.emit([record()]);
    expect(warnings).toHaveLength(1);
  });

  it('splits one batch by signal: logs to /v1/logs, metrics to /v1/metrics', async () => {
    const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      posts.push({
        url: String(url),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const { logger, warnings } = makeLogger();
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: EXPORT_OPTIONS.defaultResource,
      logger,
      signal: new AbortController().signal,
      fetchImpl,
    });
    emitter.emit([
      record(),
      {
        signal: 'metric_sum',
        name: 'service.errors',
        description: null,
        unit: '1',
        value: 2,
        startTimestamp: 1_700_000_000_000,
        timestamp: 1_700_000_060_000,
        occurrence: '2026-08-31T12:05:00.000Z',
        attributes: {},
        resourceAttributes: null,
        runId: 'run-1',
        stepIndex: 3,
        workflowRef: '@frames/detectors.workflows.json#error_rate',
        workflowTitle: 'Test workflow',
        intervalMs: null,
        workflowHash: 'h'.repeat(64),
        workflowFrame: null,
      },
    ]);
    await emitter.flush();
    expect(posts.map((post) => post.url).sort()).toEqual([
      'http://collector:4318/v1/logs',
      'http://collector:4318/v1/metrics',
    ]);
    const metrics = posts.find((post) => post.url.endsWith('/v1/metrics'))!.body;
    expect(metrics).toHaveProperty('resourceMetrics');
    expect(warnings).toHaveLength(0);
  });

  it('keeps a path prefix on the collector base URL', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0]) => {
      urls.push(String(url));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const { logger } = makeLogger();
    const emitter = createWorkflowEventEmitter({
      upstream: 'https://proxy.example/otlp',
      resourceAttributes: null,
      logger,
      signal: new AbortController().signal,
      fetchImpl,
    });
    emitter.emit([record()]);
    await emitter.flush();
    expect(urls).toEqual(['https://proxy.example/otlp/v1/logs']);
  });

  it('abandons a collector delivery that exceeds the timeout, and flush settles it', async () => {
    const fetchImpl = ((_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;
    const { logger, warnings } = makeLogger();
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: new AbortController().signal,
      fetchImpl,
      deliveryTimeoutMs: 20,
    });
    emitter.emit([record()]);
    await emitter.flush();
    expect(warnings).toHaveLength(1);
    expect(String((warnings[0] as unknown[])[1])).toContain('Failed to deliver');
  });

  it('aborts in-flight deliveries when the scheduler lifetime ends', async () => {
    const fetchImpl = ((_url: Parameters<typeof fetch>[0], init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;
    const { logger, warnings } = makeLogger();
    const lifetime = new AbortController();
    const emitter = createWorkflowEventEmitter({
      upstream: 'http://collector:4318',
      resourceAttributes: null,
      logger,
      signal: lifetime.signal,
      fetchImpl,
    });
    emitter.emit([record()]);
    lifetime.abort();
    await emitter.flush();
    expect(warnings).toHaveLength(1);
  });

  it('stamps the emitting span on every record', () => {
    const request = toExportLogsRequest([record()], EXPORT_OPTIONS, {
      traceId: 't'.repeat(32),
      spanId: 's'.repeat(16),
    }) as Request;
    expect(request.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]).toMatchObject({
      traceId: 't'.repeat(32),
      spanId: 's'.repeat(16),
    });
  });

  it('carries a structured body as an AnyValue', () => {
    const request = toExportLogsRequest(
      [record({ body: { service: 'cart', n: 2 } })],
      EXPORT_OPTIONS,
      null,
    ) as Request;
    expect(request.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.body).toEqual({
      kvlistValue: {
        values: [
          { key: 'service', value: { stringValue: 'cart' } },
          { key: 'n', value: { doubleValue: 2 } },
        ],
      },
    });
  });
});
