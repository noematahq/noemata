import { context, trace, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { SeverityNumber, logs } from '@opentelemetry/api-logs';
import { LoggerProvider } from '@opentelemetry/sdk-logs';
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TelemetryCapture } from '@noemata/telemetry';
import {
  ATTR_DB_OPERATION_NAME,
  ATTR_DB_QUERY_TEXT,
  ATTR_DB_RESPONSE_RETURNED_ROWS,
  ATTR_DB_SYSTEM_NAME,
  ATTR_NOEMATA_CANCELLED,
  ATTR_NOEMATA_DB_CACHE,
  ATTR_NOEMATA_DB_EXECUTED_SQL,
  ATTR_NOEMATA_DB_FILTER_COUNT,
  ATTR_NOEMATA_DB_INTERVAL,
  ATTR_NOEMATA_DB_MEMORY_USAGE,
  ATTR_NOEMATA_DB_PARAMETERS,
  ATTR_NOEMATA_DB_PLAN_ID,
  ATTR_NOEMATA_DB_PLAN_KEY,
  ATTR_NOEMATA_DB_QUERY_ID,
  ATTR_NOEMATA_DB_READ_BYTES,
  ATTR_NOEMATA_DB_READ_ROWS,
  ATTR_NOEMATA_DB_RESOLUTION,
  ATTR_NOEMATA_DB_RESOURCES,
  ATTR_NOEMATA_DB_RESPONSE_BYTES,
  ATTR_NOEMATA_DB_RESULT_ROWS,
  ATTR_NOEMATA_DB_SEMANTIC_SQL,
  ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT,
  ATTR_NOEMATA_DB_PROXY_UPSTREAM,
  ATTR_NOEMATA_DB_QUEUE_WAIT,
  ATTR_NOEMATA_DB_SERVER_ELAPSED,
  ATTR_NOEMATA_DB_TIMERANGE_END,
  ATTR_NOEMATA_DB_TIMERANGE_START,
  ATTR_NOEMATA_DB_TIMEZONE,
  ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ,
  ATTR_NOEMATA_DB_TRANSFORM,
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_DB_SOURCE_SQL,
  ATTR_NOEMATA_RENDER_INDEX,
  ATTR_NOEMATA_RENDER_SESSION_ID,
  ATTR_NOEMATA_QUERY_FRAME_ID,
  EVENT_NOEMATA_DB_PLAN_DEMAND,
} from '@noemata/telemetry/semconv';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { SnapshotNode } from '../blocks/runtime/snapshot.ts';
import { createMockFrameRuntime } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../blocks/nodes/testing/create_test_engine.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { planId } from '../db/plan_id.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { buildFrameRunTelemetry } from './build_frame_run_telemetry.ts';
import type { RunInspectable } from './frame_run_telemetry.ts';

/** Compact, time-independent view of the joined tree for `.toEqual()` diffs. */
function serialize(inspectables: RunInspectable[]): unknown[] {
  return inspectables.map((node) => ({
    id: node.id,
    ...(node.source && { source: node.source.path }),
    queries: node.queries.map((q) => q.compiledSQL),
    errors: node.errors.map((e) => ({
      name: e.name,
      message: e.message,
      queryCount: e.queryIds.length,
    })),
    children: serialize(node.children),
  }));
}

describe('buildFrameRunTelemetry', () => {
  let capture: TelemetryCapture;
  let tracerProvider: BasicTracerProvider;

  const root: SnapshotNode = {
    id: '$/0',
    type: '@element/inspectable',
    props: {
      children: [
        {
          id: '$/0/0',
          type: '@element/inspectable',
          props: { children: [] },
        } satisfies SnapshotNode,
        { id: '$/0/1', type: '@element/box', props: { children: [] } } satisfies SnapshotNode,
      ],
    },
  };

  // Mirrors `Engine.getNodeSourceLocation`: authored source by node id, absent
  // for a node the engine can't trace back to a document. Boundaries carry no
  // stamped `source` prop, so this is the only way source reaches the build.
  const resolveSource = (nodeId: string) =>
    nodeId === '$/0' ? { path: '@frames/test.frame.json', line: 3 } : undefined;

  // Mirrors `Engine.readableNodeId`: NEAREST (longest) declared-id alias plus
  // the positional remainder, identity for unaliased ids.
  const readableNodeId = (nodeId: string): string => {
    const aliases: Record<string, string> = { '$/0': 'panel', '$/0/0': 'panel/inner' };
    const prefixes = Object.keys(aliases).sort((a, b) => b.length - a.length);
    for (const prefix of prefixes) {
      if (nodeId === prefix || nodeId.startsWith(`${prefix}/`)) {
        return aliases[prefix] + nodeId.slice(prefix.length);
      }
    }
    return nodeId;
  };

  beforeEach(() => {
    // Another file in this worker may have registered globals via
    // `initBrowserTelemetry` (first-write-wins); clear them so ours land.
    logs.disable();
    context.disable();

    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    capture = new TelemetryCapture();
    tracerProvider = new BasicTracerProvider({ spanProcessors: [capture.spanProcessor] });
    logs.setGlobalLoggerProvider(new LoggerProvider({ processors: [capture.logRecordProcessor] }));
  });

  afterEach(() => {
    logs.disable();
    context.disable();
  });

  /**
   * End a database span attributed to `nodeId`; `within` runs inside the
   * span's active context before it ends (e.g. to emit a correlated log).
   */
  function endDBSpan(nodeId: string, sql: string, within?: () => void): string {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, nodeId);
    span.setAttribute(ATTR_DB_QUERY_TEXT, sql);
    if (within) {
      context.with(trace.setSpan(context.active(), span), within);
    }
    const spanId = span.spanContext().spanId;
    span.end();
    return spanId;
  }

  function endDBSpanWithFailure(nodeId: string, sql: string, message = 'query failed'): string {
    return endDBSpan(nodeId, sql, () => {
      logs.getLogger('test').emit({
        severityNumber: SeverityNumber.ERROR,
        body: message,
        attributes: { 'exception.type': 'Error', 'exception.message': message },
      });
    });
  }

  function build() {
    return buildFrameRunTelemetry({
      root,
      readableNodeId,
      resolveSource,
      spans: capture.getSpans(),
      logs: capture.getLogs(),
    });
  }

  it('produces the inspectable skeleton when nothing was captured', () => {
    expect(serialize(build().inspectables)).toEqual([
      {
        id: 'panel',
        source: '@frames/test.frame.json',
        queries: [],
        errors: [],
        children: [{ id: 'panel/inner', queries: [], errors: [], children: [] }],
      },
    ]);
    expect(build().loadStart).toBe(0);
  });

  it('attaches database spans to the deepest matching inspectable, orphans to one unattributed group', () => {
    endDBSpan('$/0/0/2', 'SELECT inner');
    endDBSpan('$/0/9', 'SELECT outer');
    // Two orphans on DIFFERENT node paths collapse into a single group.
    endDBSpan('$/1/0', 'SELECT orphan');
    endDBSpan('$/2/3', 'SELECT orphan2');
    // Ignored: a non-database span with a node id, and a database span
    // without one.
    const fetchSpan = tracerProvider.getTracer('test').startSpan('GET');
    fetchSpan.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/9');
    fetchSpan.end();
    const anonymous = tracerProvider.getTracer('test').startSpan('SELECT');
    anonymous.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    anonymous.end();

    const { inspectables, loadStart } = build();
    expect(serialize(inspectables)).toEqual([
      {
        id: 'panel',
        source: '@frames/test.frame.json',
        queries: ['SELECT outer'],
        errors: [],
        children: [{ id: 'panel/inner', queries: ['SELECT inner'], errors: [], children: [] }],
      },
      {
        id: '(unattributed)',
        queries: ['SELECT orphan', 'SELECT orphan2'],
        errors: [],
        children: [],
      },
    ]);
    const starts = [...inspectables[0].queries, ...inspectables[0].children[0].queries].map(
      (q) => q.start,
    );
    expect(loadStart).toBe(Math.min(...starts, inspectables[1].queries[0].start));
  });

  it('attaches node error logs by node id and exception logs via their span', () => {
    const spanId = endDBSpanWithFailure('$/0/0/2', 'SELECT failing');
    logs.getLogger('test').emit({
      severityNumber: SeverityNumber.ERROR,
      body: 'node exploded',
      attributes: {
        'exception.type': 'RuntimeError',
        'exception.message': 'node exploded',
        [ATTR_NOEMATA_NODE_ID]: '$/0/9',
      },
    });
    // Below the error threshold — ignored.
    logs.getLogger('test').emit({
      severityNumber: SeverityNumber.INFO,
      body: 'benign',
      attributes: { [ATTR_NOEMATA_NODE_ID]: '$/0/9' },
    });

    const { inspectables } = build();
    expect(serialize(inspectables)).toEqual([
      {
        id: 'panel',
        source: '@frames/test.frame.json',
        queries: [],
        errors: [{ name: 'RuntimeError', message: 'node exploded', queryCount: 0 }],
        children: [
          {
            id: 'panel/inner',
            queries: ['SELECT failing'],
            errors: [{ name: 'Error', message: 'query failed', queryCount: 1 }],
            children: [],
          },
        ],
      },
    ]);
    expect(inspectables[0].children[0].errors[0].queryIds).toEqual([spanId]);
  });

  it('dedupes errors per inspectable, merging query ids', () => {
    const first = endDBSpanWithFailure('$/0/0/2', 'SELECT a');
    const second = endDBSpanWithFailure('$/0/0/2', 'SELECT b');

    const { inspectables } = build();
    const inner = inspectables[0].children[0];
    expect(inner.errors).toHaveLength(1);
    expect(new Set(inner.errors[0].queryIds)).toEqual(new Set([first, second]));
  });

  it('collapses one failure logged twice into the record carrying the source snippet', () => {
    // What a failed query really produces: the DB client's span-scoped record
    // (root cause, query id) and the engine's node-scoped one, whose message is
    // the same first line plus the authored snippet.
    // The span record keeps the backend's message verbatim, trailing space and
    // all; the node record trims the cause before appending its snippet. The
    // two must still read as one failure — this cost a real dedupe miss.
    const spanId = endDBSpanWithFailure('$/0/0/2', 'SELECT failing', 'query failed ');
    logs.getLogger('test').emit({
      severityNumber: SeverityNumber.ERROR,
      body: 'query failed\n\n> 1 | {"@expr/query": "SELECT failing"}\n\n',
      attributes: {
        'exception.type': 'ExpressionError',
        [ATTR_NOEMATA_NODE_ID]: '$/0/0/2',
      },
    });

    const errors = build().inspectables[0].children[0].errors;
    expect(errors).toHaveLength(1);
    expect(errors[0].name).toBe('ExpressionError');
    expect(errors[0].message).toContain('@expr/query');
    // Still points at the query behind it, which only the span record knew.
    expect(errors[0].queryIds).toEqual([spanId]);
  });

  it('keeps two batch failures apart even though both open with the same line', () => {
    // `describeError` renders a multi-cause failure as `N errors:\n  - …`, so a
    // shared opening line says nothing about the failures being the same one.
    for (const detail of ['bad column x', 'bad column y']) {
      logs.getLogger('test').emit({
        severityNumber: SeverityNumber.ERROR,
        body: `2 errors:\n  - ${detail}\n  - timeout`,
        attributes: { 'exception.type': 'RuntimeError', [ATTR_NOEMATA_NODE_ID]: '$/0/0/2' },
      });
    }

    const errors = build().inspectables[0].children[0].errors;
    expect(errors.map((error) => error.message.split('\n')[1])).toEqual([
      '  - bad column x',
      '  - bad column y',
    ]);
  });

  it('lifts cache / rows / bytes / operation / executed-SQL onto the query', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT {p:UInt32}');
    span.setAttribute(ATTR_NOEMATA_DB_EXECUTED_SQL, 'SELECT 5');
    span.setAttribute(ATTR_NOEMATA_DB_CACHE, 'hit');
    span.setAttribute(ATTR_DB_RESPONSE_RETURNED_ROWS, 0);
    span.setAttribute(ATTR_NOEMATA_DB_RESPONSE_BYTES, 2_048);
    span.setAttribute(ATTR_DB_OPERATION_NAME, 'SELECT');
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    expect(query).toMatchObject({
      compiledSQL: 'SELECT {p:UInt32}',
      executedSQL: 'SELECT 5',
      status: 'ok',
      cache: 'hit',
      returnedRows: 0, // a zero row count is reported, not dropped as falsy
      responseBytes: 2_048,
      operation: 'SELECT',
    });
    // No authored SQL stamped → the source layer falls back to the compiled statement.
    expect(query.sourceSQL).toBe('SELECT {p:UInt32}');
  });

  it('records the owning block (id + source) on the query', () => {
    endDBSpan('$/0', 'SELECT owned'); // attaches to `panel` (has source)
    endDBSpan('$/0/0', 'SELECT inner'); // attaches to `panel/inner` (no source)

    const owned = build().inspectables[0].queries[0];
    expect(owned.owner).toEqual({
      id: 'panel',
      source: { path: '@frames/test.frame.json', line: 3 },
    });
    const inner = build().inspectables[0].children[0].queries[0];
    expect(inner.owner).toEqual({ id: 'panel/inner' });
  });

  it('uses the authored source SQL for the query source when stamped', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'WITH v AS (…) SELECT * FROM v'); // compiled
    span.setAttribute(ATTR_NOEMATA_DB_SOURCE_SQL, 'SELECT * FROM traces'); // authored
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    // The row source is the uncompiled/authored SQL; compiled stays separate.
    expect(query.sourceSQL).toBe('SELECT * FROM traces');
    expect(query.compiledSQL).toBe('WITH v AS (…) SELECT * FROM v');
  });

  it('lifts the semantic SQL and the run-time query context onto the query', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'WITH v AS (…) SELECT * FROM otel_traces');
    span.setAttribute(ATTR_NOEMATA_DB_SEMANTIC_SQL, 'SELECT * FROM traces');
    span.setAttribute(ATTR_NOEMATA_DB_EXECUTED_SQL, 'SELECT * FROM otel_traces');
    span.setAttribute(ATTR_NOEMATA_DB_TIMERANGE_START, 1_000);
    span.setAttribute(ATTR_NOEMATA_DB_TIMERANGE_END, 2_000);
    span.setAttribute(ATTR_NOEMATA_DB_RESOLUTION, 'high');
    span.setAttribute(ATTR_NOEMATA_DB_TIMEZONE, 'UTC');
    span.setAttribute(ATTR_NOEMATA_DB_TRANSFORM, 'previous_period');
    span.setAttribute(ATTR_NOEMATA_DB_FILTER_COUNT, 2);
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    expect(query).toMatchObject({
      semanticSQL: 'SELECT * FROM traces',
      executedSQL: 'SELECT * FROM otel_traces',
      context: {
        timerangeStart: 1_000,
        timerangeEnd: 2_000,
        resolution: 'high',
        timezone: 'UTC',
        transform: 'previous_period',
        filterCount: 2,
      },
    });
  });

  it('lifts the server query id, scan/result summary, and bound parameters', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT {p:UInt32}');
    span.setAttribute(ATTR_NOEMATA_DB_QUERY_ID, 'q-abc-123');
    span.setAttribute(ATTR_NOEMATA_DB_READ_ROWS, 1_000_000);
    span.setAttribute(ATTR_NOEMATA_DB_READ_BYTES, 8_000_000);
    span.setAttribute(ATTR_NOEMATA_DB_TOTAL_ROWS_TO_READ, 2_000_000);
    span.setAttribute(ATTR_NOEMATA_DB_RESULT_ROWS, 42);
    // Server elapsed and the waits are stored in seconds, surfaced in milliseconds.
    span.setAttribute(ATTR_NOEMATA_DB_SERVER_ELAPSED, 0.125);
    span.setAttribute(ATTR_NOEMATA_DB_QUEUE_WAIT, 0.02);
    span.setAttribute(ATTR_NOEMATA_DB_PROXY_QUEUE_WAIT, 0.03);
    span.setAttribute(ATTR_NOEMATA_DB_PROXY_UPSTREAM, 0.14);
    span.setAttribute(ATTR_NOEMATA_DB_MEMORY_USAGE, 2_925_516);
    span.setAttribute(ATTR_NOEMATA_DB_PARAMETERS, JSON.stringify({ p: 5 }));
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    expect(query).toMatchObject({
      queryId: 'q-abc-123',
      scannedRows: 1_000_000,
      scannedBytes: 8_000_000,
      totalRowsToRead: 2_000_000,
      resultRows: 42,
      serverElapsedMs: 125,
      queueWaitMs: 20,
      proxyQueueWaitMs: 30,
      proxyUpstreamMs: 140,
      memoryBytes: 2_925_516,
      parameters: { p: 5 },
    });
  });

  it('lifts the render session id and 0-based render index onto the query', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT 1');
    span.setAttribute(ATTR_NOEMATA_RENDER_SESSION_ID, 'session-abc');
    span.setAttribute(ATTR_NOEMATA_RENDER_INDEX, 1);
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    expect(query).toMatchObject({ renderSessionId: 'session-abc', renderIndex: 1 });
  });

  it('keeps every render of the frame — the panel accumulates until cleared', () => {
    const dbSpan = (sql: string, session: string, index: number) => {
      const span = tracerProvider.getTracer('test').startSpan('SELECT');
      span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
      span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
      span.setAttribute(ATTR_DB_QUERY_TEXT, sql);
      span.setAttribute(ATTR_NOEMATA_RENDER_SESSION_ID, session);
      span.setAttribute(ATTR_NOEMATA_RENDER_INDEX, index);
      span.end();
    };
    dbSpan('SELECT initial', 's1', 0);
    dbSpan('SELECT refreshed', 's1', 1);
    dbSpan('SELECT other-session', 's2', 1);

    const queries = build().inspectables[0].children[0].queries.map((q) => q.compiledSQL);
    expect(queries).toEqual(['SELECT initial', 'SELECT refreshed', 'SELECT other-session']);
  });

  it('lifts the query frame id onto the query beside the rendered route', () => {
    const span = tracerProvider.getTracer('test').startSpan('SELECT');
    span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    span.setAttribute(ATTR_DB_QUERY_TEXT, 'SELECT 1');
    span.setAttribute(ATTR_NOEMATA_FRAME_ID, 'services');
    span.setAttribute(ATTR_NOEMATA_QUERY_FRAME_ID, 'services/checkout');
    span.end();

    const query = build().inspectables[0].children[0].queries[0];
    expect(query).toMatchObject({ frameId: 'services', queryFrameId: 'services/checkout' });
  });

  it('marks cancelled and errored queries by status', () => {
    const cancelled = tracerProvider.getTracer('test').startSpan('SELECT');
    cancelled.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    cancelled.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    cancelled.setAttribute(ATTR_NOEMATA_CANCELLED, true);
    cancelled.end();

    const failed = tracerProvider.getTracer('test').startSpan('SELECT');
    failed.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
    failed.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    failed.setStatus({ code: SpanStatusCode.ERROR });
    failed.end();

    const statuses = build()
      .inspectables[0].children[0].queries.map((q) => q.status)
      .sort();
    expect(statuses).toEqual(['cancelled', 'error']);
  });

  it('correlates an exception log to a non-database span via its node', () => {
    // A non-DB instrumented span (no db.system.name) that fails: its node path
    // must still be registered so the correlated exception log resolves.
    const span = tracerProvider.getTracer('test').startSpan('frame.op');
    span.setAttribute(ATTR_NOEMATA_NODE_ID, '$/0/0');
    context.with(trace.setSpan(context.active(), span), () => {
      logs.getLogger('test').emit({
        severityNumber: SeverityNumber.ERROR,
        body: 'op failed',
        attributes: { 'exception.type': 'Error' },
      });
    });
    span.end();

    const errors = build().inspectables[0].children[0].errors;
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('op failed');
  });

  it('scopes to the current frame: drops a foreign frame’s synthetic spans, keeps composed-frame spans on live inspectables', () => {
    const dbSpan = (nodeId: string, frameId: string, sql: string) => {
      const span = tracerProvider.getTracer('test').startSpan('SELECT');
      span.setAttribute(ATTR_DB_SYSTEM_NAME, 'clickhouse');
      span.setAttribute(ATTR_NOEMATA_NODE_ID, nodeId);
      span.setAttribute(ATTR_NOEMATA_FRAME_ID, frameId);
      span.setAttribute(ATTR_DB_QUERY_TEXT, sql);
      span.end();
    };
    // Current frame, on a real inspectable.
    dbSpan('$/0/0/1', 'frame/current', 'SELECT current');
    // A composed sub-frame carries its own id but renders on a live inspectable.
    dbSpan('$/0/0/2', 'frame/composed', 'SELECT composed');
    // A stale foreign frame whose node path matches no inspectable → dropped.
    dbSpan('$/9/9', 'frame/stale', 'SELECT stale');

    const { inspectables } = buildFrameRunTelemetry({
      root,
      readableNodeId,
      resolveSource,
      spans: capture.getSpans(),
      logs: capture.getLogs(),
      currentFrameId: 'frame/current',
    });
    const sqls = inspectables.flatMap((n) => [
      ...n.queries.map((q) => q.compiledSQL),
      ...n.children.flatMap((c) => c.queries.map((q) => q.compiledSQL)),
    ]);
    expect(new Set(sqls)).toEqual(new Set(['SELECT current', 'SELECT composed']));
    // The kept query carries its frame id for grouping/display.
    const inner = inspectables[0].children[0].queries;
    expect(new Set(inner.map((q) => q.frameId))).toEqual(
      new Set(['frame/current', 'frame/composed']),
    );
  });

  it('gives distinct same-node same-instant errors unique ids', () => {
    logs.getLogger('test').emit({
      severityNumber: SeverityNumber.ERROR,
      body: 'error A',
      attributes: { 'exception.type': 'TypeError', [ATTR_NOEMATA_NODE_ID]: '$/0/0' },
    });
    logs.getLogger('test').emit({
      severityNumber: SeverityNumber.ERROR,
      body: 'error B',
      attributes: { 'exception.type': 'RangeError', [ATTR_NOEMATA_NODE_ID]: '$/0/0' },
    });

    const errors = build().inspectables[0].children[0].errors;
    expect(errors).toHaveLength(2);
    expect(new Set(errors.map((e) => e.id)).size).toBe(2);
  });

  it("attaches the latest demand record of each query's plan and the query's interval", () => {
    const emitDemand = (plan: string, body: string) =>
      logs.getLogger('test').emit({
        severityNumber: SeverityNumber.INFO,
        eventName: EVENT_NOEMATA_DB_PLAN_DEMAND,
        body,
        attributes: { [ATTR_NOEMATA_DB_PLAN_ID]: plan },
      });
    emitDemand(planId('key-a'), '{"plan":"a","levels":[1]}');
    emitDemand(planId('key-a'), '{"plan":"a","levels":[2]}');
    emitDemand(planId('key-unseen'), '{"plan":"unseen","levels":[]}');
    endDBSpan('$/0/0', 'SELECT a', () => {
      trace.getActiveSpan()?.setAttribute(ATTR_NOEMATA_DB_PLAN_KEY, 'key-a');
      trace.getActiveSpan()?.setAttribute(ATTR_NOEMATA_DB_INTERVAL, '5m');
    });
    endDBSpan('$/0/0', 'SELECT b', () => {
      trace.getActiveSpan()?.setAttribute(ATTR_NOEMATA_DB_PLAN_KEY, 'key-b');
    });
    expect(
      build().inspectables[0].children[0].queries.map((query) => ({
        sql: query.compiledSQL,
        demand: query.demand,
        interval: query.context?.interval,
      })),
    ).toEqual([
      { sql: 'SELECT a', demand: '{"plan":"a","levels":[2]}', interval: '5m' },
      { sql: 'SELECT b', demand: undefined, interval: undefined },
    ]);
  });

  it('decodes the resources a span records and leaves them out of a span without the attribute', () => {
    const uses = [
      { skipped_rollup: { name: 'requests/1h', code: 'grain', reason: '1h does not divide 5m' } },
    ];
    endDBSpan('$/0/0', 'SELECT read', () => {
      trace.getActiveSpan()?.setAttribute(ATTR_NOEMATA_DB_RESOURCES, JSON.stringify(uses));
    });
    endDBSpan('$/0/0', 'SELECT plain');
    expect(
      build().inspectables[0].children[0].queries.map((query) => ({
        sql: query.compiledSQL,
        resources: query.resources,
      })),
    ).toEqual([
      { sql: 'SELECT read', resources: uses },
      { sql: 'SELECT plain', resources: undefined },
    ]);
  });
});

/**
 * The fixture suite above stubs `resolveSource`, so it can't catch a builder
 * that resolves nothing against a real engine — which is exactly how the
 * stamped-`source` regression stayed invisible. These drive the real
 * `Engine.getNodeSourceLocation` over a rendered document instead.
 */
describe('buildFrameRunTelemetry (engine-backed)', () => {
  async function renderPage(page: unknown, path: string) {
    const definition = { title: 'T', page } as PageDefinition;
    const document = documentFromDefinition(pageDocumentKind, definition, { path });
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ document }),
    );
    const snapshot = await renderAndSettle(engine, document.definition.page as AbstractBlock);
    const telemetry = buildFrameRunTelemetry({
      root: snapshot.root,
      readableNodeId: (nodeId) => engine.readableNodeId(nodeId),
      resolveSource: (nodeId) => engine.getNodeSourceLocation(nodeId),
      spans: [],
      logs: [],
    });
    engine.dispose();
    return telemetry;
  }

  it('resolves an inspectable to its authored path, line, and snippet', async () => {
    const { inspectables } = await renderPage(
      { '@block/panel': { title: 'P', '@block/text': 'body' } },
      '@frames/x.page.json',
    );
    const source = inspectables[0]?.source;
    expect(source?.path).toBe('@frames/x.page.json');
    expect(typeof source?.line).toBe('number');
    expect(source?.snippet).toContain('@block/panel');
  });

  it('resolves a nested inspectable, not just the root boundary', async () => {
    // The Files tab's per-file counts come from the whole tree, so a builder
    // that resolved only root boundaries would still look right on a flat page.
    const { inspectables } = await renderPage(
      { '@block/panel': { title: 'Outer', '@block/panel': { title: 'Inner' } } },
      '@frames/nested.page.json',
    );
    const outer = inspectables[0];
    const inner = outer?.children[0];
    expect(inner).toBeDefined();
    expect([outer?.source?.path, inner?.source?.path]).toEqual([
      '@frames/nested.page.json',
      '@frames/nested.page.json',
    ]);
    // The nested boundary resolves to its OWN authored line, not its parent's.
    expect(inner!.source!.line).toBeGreaterThan(outer!.source!.line!);
  });
});
