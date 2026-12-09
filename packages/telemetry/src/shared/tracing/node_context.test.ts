import { context, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ATTR_NOEMATA_DB_BUCKET_SECONDS,
  ATTR_NOEMATA_DB_FILTER_COUNT,
  ATTR_NOEMATA_DB_FILTERS,
  ATTR_NOEMATA_DB_INTERVAL,
  ATTR_NOEMATA_DB_SELECTED_END,
  ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS,
  ATTR_NOEMATA_DB_SEMANTIC_SQL,
  ATTR_NOEMATA_DB_SEMANTIC_STATEMENT,
  ATTR_NOEMATA_DB_TIMERANGE_END,
  ATTR_NOEMATA_DB_TIMERANGE_START,
  ATTR_NOEMATA_DB_WINDOW_SECONDS,
  ATTR_NOEMATA_FRAME_ID,
  ATTR_NOEMATA_ROUTE,
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_NODE_PATH,
  ATTR_NOEMATA_NODE_TYPE,
  ATTR_NOEMATA_RENDER_INDEX,
  ATTR_NOEMATA_RENDER_SESSION_ID,
  ATTR_NOEMATA_WORKFLOW_REF,
} from '../semconv.ts';
import { withWorkflowContext } from './component_context.ts';
import {
  NodeContextSpanProcessor,
  getNodeTelemetryContext,
  withNodeTelemetryContext,
} from './node_context.ts';
import { STATEMENT_IDENTITY_FIELDS } from './statement_identity.ts';

describe('node telemetry context', () => {
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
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

  it('exposes the ambient node context inside the scope only', () => {
    expect(getNodeTelemetryContext(context.active())).toBeUndefined();
    withNodeTelemetryContext({ nodeId: '$/0', nodePath: () => '$/0', nodeType: null }, () => {
      expect(getNodeTelemetryContext(context.active())?.nodeId).toBe('$/0');
    });
    expect(getNodeTelemetryContext(context.active())).toBeUndefined();
  });

  it('stamps noemata.node.id onto spans started under the scope', () => {
    const tracer = trace.getTracer('test');

    withNodeTelemetryContext(
      { nodeId: '$/0/body/0', nodePath: () => '$/0/body/0', nodeType: null },
      () => {
        tracer.startSpan('inside').end();
      },
    );
    tracer.startSpan('outside').end();

    const attrs = Object.fromEntries(
      exporter.getFinishedSpans().map((s) => [s.name, s.attributes[ATTR_NOEMATA_NODE_ID]]),
    );
    expect(attrs).toEqual({
      inside: '$/0/body/0',
      outside: undefined,
    });
  });

  it('stamps noemata.node.path from the lazy producer, the position included', () => {
    const tracer = trace.getTracer('test');

    withNodeTelemetryContext(
      { nodeId: '$/0/0', nodePath: () => 'token_cost/body/0', nodeType: null },
      () => {
        tracer.startSpan('aliased').end();
      },
    );
    // No ancestor declared an id, so the readable path is the position.
    withNodeTelemetryContext({ nodeId: '$/1/0', nodePath: () => '$/1/0', nodeType: null }, () => {
      tracer.startSpan('unaliased').end();
    });

    const attrs = Object.fromEntries(
      exporter.getFinishedSpans().map((s) => [s.name, s.attributes[ATTR_NOEMATA_NODE_PATH]]),
    );
    expect(attrs).toEqual({ aliased: 'token_cost/body/0', unaliased: '$/1/0' });
  });

  it('stamps noemata.node.type when the context names one', () => {
    const tracer = trace.getTracer('test');

    withNodeTelemetryContext(
      { nodeId: '$/0', nodePath: () => '$/0', nodeType: '@expr/timeseries_query' },
      () => tracer.startSpan('typed').end(),
    );
    withNodeTelemetryContext({ nodeId: '$/1', nodePath: () => '$/1', nodeType: null }, () =>
      tracer.startSpan('fallback').end(),
    );

    const attrs = Object.fromEntries(
      exporter.getFinishedSpans().map((s) => [s.name, s.attributes[ATTR_NOEMATA_NODE_TYPE]]),
    );
    expect(attrs).toEqual({ typed: '@expr/timeseries_query', fallback: undefined });
  });

  it('resolves noemata.node.path separately for each span', () => {
    const tracer = trace.getTracer('test');
    // What the engine does: the alias registers during the cycle that opens
    // the context, so the producer answers positionally at first.
    let alias = '$/0';
    const node = { nodeId: '$/0', nodePath: () => alias, nodeType: null };

    withNodeTelemetryContext(node, () => {
      tracer.startSpan('before-alias').end();
      alias = 'token_cost';
      tracer.startSpan('after-alias').end();
    });

    const attrs = Object.fromEntries(
      exporter.getFinishedSpans().map((s) => [s.name, s.attributes[ATTR_NOEMATA_NODE_PATH]]),
    );
    expect(attrs).toEqual({ 'before-alias': '$/0', 'after-alias': 'token_cost' });
  });

  it('stamps each identity field as its span attribute and skips empty values', () => {
    const tracer = trace.getTracer('test');

    withNodeTelemetryContext(
      {
        nodeId: '$/0',
        nodePath: () => '$/0',
        nodeType: null,
        identity: {
          routeId: 'services/{ServiceName}/+/report',
          frameId: 'services/checkout/+/report',
          pageId: '+/report',
          queryRouteId: 'hosts/{HostName}',
          queryFrameId: 'hosts/web-1',
          queryFrameDocumentId: 'hosts/{HostName}',
        },
      },
      () => tracer.startSpan('embedded').end(),
    );
    withNodeTelemetryContext(
      {
        nodeId: '$/1',
        nodePath: () => '$/1',
        nodeType: null,
        identity: {
          routeId: '+/detections',
          frameId: '+/detections',
        },
      },
      () => tracer.startSpan('root').end(),
    );
    withNodeTelemetryContext({ nodeId: '$/2', nodePath: () => '$/2', nodeType: null }, () =>
      tracer.startSpan('unrouted').end(),
    );

    const byName = Object.fromEntries(
      exporter
        .getFinishedSpans()
        .map((s) => [
          s.name,
          Object.fromEntries(
            STATEMENT_IDENTITY_FIELDS.flatMap(({ attribute }) =>
              s.attributes[attribute] === undefined ? [] : [[attribute, s.attributes[attribute]]],
            ),
          ),
        ]),
    );
    expect(byName).toEqual({
      embedded: {
        [ATTR_NOEMATA_ROUTE]: 'services/{ServiceName}/+/report',
        [ATTR_NOEMATA_FRAME_ID]: 'services/checkout/+/report',
        'noemata.page_id': '+/report',
        'noemata.query.route': 'hosts/{HostName}',
        'noemata.query.frame_id': 'hosts/web-1',
        'noemata.query.frame_document_id': 'hosts/{HostName}',
      },
      root: { [ATTR_NOEMATA_ROUTE]: '+/detections', [ATTR_NOEMATA_FRAME_ID]: '+/detections' },
      unrouted: {},
    });
  });

  it('stamps the render session id + 0-based render index when the context carries them', () => {
    const tracer = trace.getTracer('test');

    withNodeTelemetryContext(
      {
        nodeId: '$/0',
        nodePath: () => '$/0',
        nodeType: null,
        renderSessionId: 's1',
        renderIndex: 0,
      },
      () => {
        tracer.startSpan('initial').end();
      },
    );
    withNodeTelemetryContext(
      {
        nodeId: '$/1',
        nodePath: () => '$/1',
        nodeType: null,
        renderSessionId: 's1',
        renderIndex: 1,
      },
      () => {
        tracer.startSpan('requery').end();
      },
    );
    withNodeTelemetryContext({ nodeId: '$/2', nodePath: () => '$/2', nodeType: null }, () => {
      tracer.startSpan('no-render').end();
    });

    const byName = Object.fromEntries(
      exporter.getFinishedSpans().map((s) => [
        s.name,
        {
          session: s.attributes[ATTR_NOEMATA_RENDER_SESSION_ID],
          index: s.attributes[ATTR_NOEMATA_RENDER_INDEX],
        },
      ]),
    );
    expect(byName).toEqual({
      initial: { session: 's1', index: 0 },
      requery: { session: 's1', index: 1 },
      'no-render': { session: undefined, index: undefined },
    });
  });

  it('stamps the semantic statement and the query context the node carries', () => {
    const tracer = trace.getTracer('test');
    withNodeTelemetryContext(
      {
        nodeId: '$/0',
        nodePath: () => '$/0',
        nodeType: null,
        semanticSql: () => ({
          sql: "SELECT count() FROM traces WHERE Service = 'web'",
          parameterized: 'SELECT count() FROM traces WHERE Service = {Service:String}',
          parameters: '{"Service":"web"}',
        }),
        dbContext: {
          timerangeStart: 1_000,
          timerangeEnd: 2_000,
          selectedEnd: 1_900,
          interval: '5m',
          filterCount: 1,
          filters: '[{"sql":"Status = \'Error\'","tables":["traces"]}]',
        },
      },
      () => {
        tracer.startSpan('statement').end();
      },
    );
    withNodeTelemetryContext({ nodeId: '$/1', nodePath: () => '$/1', nodeType: null }, () => {
      tracer.startSpan('bare').end();
    });

    const [statement, bare] = exporter.getFinishedSpans();
    expect({
      sql: statement!.attributes[ATTR_NOEMATA_DB_SEMANTIC_SQL],
      parameterized: statement!.attributes[ATTR_NOEMATA_DB_SEMANTIC_STATEMENT],
      parameters: statement!.attributes[ATTR_NOEMATA_DB_SEMANTIC_PARAMETERS],
      start: statement!.attributes[ATTR_NOEMATA_DB_TIMERANGE_START],
      end: statement!.attributes[ATTR_NOEMATA_DB_TIMERANGE_END],
      selectedEnd: statement!.attributes[ATTR_NOEMATA_DB_SELECTED_END],
      interval: statement!.attributes[ATTR_NOEMATA_DB_INTERVAL],
      filterCount: statement!.attributes[ATTR_NOEMATA_DB_FILTER_COUNT],
      filters: statement!.attributes[ATTR_NOEMATA_DB_FILTERS],
    }).toEqual({
      sql: "SELECT count() FROM traces WHERE Service = 'web'",
      parameterized: 'SELECT count() FROM traces WHERE Service = {Service:String}',
      parameters: '{"Service":"web"}',
      start: 1_000,
      end: 2_000,
      selectedEnd: 1_900,
      interval: '5m',
      filterCount: 1,
      filters: '[{"sql":"Status = \'Error\'","tables":["traces"]}]',
    });
    expect(Object.keys(bare!.attributes).filter((name) => name.startsWith('noemata.db.'))).toEqual(
      [],
    );
  });

  it('stamps the workflow ref, bucket width, and window length a statement runs with', () => {
    const tracer = trace.getTracer('test');
    const node = {
      nodeId: '$/0',
      nodePath: () => '$/0',
      nodeType: null,
      dbContext: { timerangeStart: 0, timerangeEnd: 3_600_500, bucketSeconds: 300 },
    };
    withWorkflowContext('@frames/a.workflows.json#errors', () =>
      withNodeTelemetryContext(node, () => {
        tracer.startSpan('workflow statement').end();
      }),
    );
    withNodeTelemetryContext(node, () => {
      tracer.startSpan('page statement').end();
    });

    const attribution = exporter.getFinishedSpans().map(({ name, attributes }) => ({
      name,
      workflow: attributes[ATTR_NOEMATA_WORKFLOW_REF],
      bucket: attributes[ATTR_NOEMATA_DB_BUCKET_SECONDS],
      window: attributes[ATTR_NOEMATA_DB_WINDOW_SECONDS],
    }));
    expect(attribution).toEqual([
      {
        name: 'workflow statement',
        workflow: '@frames/a.workflows.json#errors',
        bucket: 300,
        window: 3_600,
      },
      { name: 'page statement', workflow: undefined, bucket: 300, window: 3_600 },
    ]);
  });

  it('propagates across async continuations started within the scope', async () => {
    const tracer = trace.getTracer('test');

    await withNodeTelemetryContext(
      { nodeId: '$/9', nodePath: () => '$/9', nodeType: null },
      async () => {
        await Promise.resolve();
        tracer.startSpan('after-await').end();
      },
    );

    const [span] = exporter.getFinishedSpans();
    expect(span.attributes[ATTR_NOEMATA_NODE_ID]).toBe('$/9');
  });
});
