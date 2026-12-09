import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTelemetryResource } from '../config/create_telemetry_resource.ts';
import { withComponentContext, withWorkflowContext } from './component_context.ts';
import { dbLogComment, relayedAttribution } from './db_log_comment.ts';
import { withNodeTelemetryContext } from './node_context.ts';

const contextManager = new AsyncLocalStorageContextManager();

beforeEach(() => {
  contextManager.enable();
  context.setGlobalContextManager(contextManager);
});

afterEach(() => {
  context.disable();
  contextManager.disable();
});

describe('dbLogComment', () => {
  it('names the app, the component, the kind, and the emitting instance', () => {
    const resource = createTelemetryResource('server', { 'service.name': 'noemata-test' });
    const tag = withComponentContext('scheduler', () => dbLogComment({ kind: 'file_store' }));

    expect(JSON.parse(tag)).toEqual({
      app: 'noemata',
      component: 'scheduler',
      kind: 'file_store',
      service: 'noemata-test',
      instance: resource.attributes['service.instance.id'],
    });
  });

  it('names the workflow a run issues statements for', () => {
    const tag = withComponentContext('workflow', () =>
      withWorkflowContext('@frames/@noemata/detectors.workflows.json#workflow_failing', () =>
        dbLogComment({ kind: 'workflow' }),
      ),
    );

    expect(JSON.parse(tag)).toMatchObject({
      component: 'workflow',
      workflow: '@frames/@noemata/detectors.workflows.json#workflow_failing',
      kind: 'workflow',
    });
    expect(
      JSON.parse(withComponentContext('workflow', () => dbLogComment({ kind: 'workflow' }))),
    ).not.toHaveProperty('workflow');
  });

  it('names the deployment environment the resource carries', () => {
    createTelemetryResource('server', { 'service.name': 'noemata-test' }, { environment: 'demo' });
    const tagged = JSON.parse(dbLogComment({ kind: 'panel' }));
    createTelemetryResource('server', { 'service.name': 'noemata-test' });
    const untagged = JSON.parse(dbLogComment({ kind: 'panel' }));

    expect({ tagged: tagged.environment, untagged: 'environment' in untagged }).toEqual({
      tagged: 'demo',
      untagged: false,
    });
  });

  it('names the deployment the resource carries', () => {
    createTelemetryResource('server', {
      'service.name': 'noemata-test',
      'noemata.deployment.name': 'noemata_wt_scratch',
    });
    const tagged = JSON.parse(dbLogComment({ kind: 'panel' }));
    createTelemetryResource('server', { 'service.name': 'noemata-test' });
    const untagged = JSON.parse(dbLogComment({ kind: 'panel' }));

    expect({ tagged: tagged.deployment, untagged: 'deployment' in untagged }).toEqual({
      tagged: 'noemata_wt_scratch',
      untagged: false,
    });
  });

  it('omits the component outside any', () => {
    expect(JSON.parse(dbLogComment({ kind: 'panel' }))).not.toHaveProperty('component');
  });
});

describe('dbLogComment attribution', () => {
  it('names the plan, identity, and node of the ambient node context', () => {
    createTelemetryResource('server', { 'service.name': 'noemata-test' });
    const tag = withNodeTelemetryContext(
      {
        nodeId: 'page/0',
        nodePath: () => 'token_cost/body/0',
        nodeType: '@block/table',
        identity: {
          routeId: 'services/{ServiceName}/+/manage/resources',
          frameId: 'services/checkout/+/manage/resources',
          pageId: '+/manage/resources',
          queryRouteId: 'hosts/{HostName}',
          queryFrameId: 'hosts/web-1',
          queryFrameDocumentId: 'hosts/{HostName}',
        },
        planKey: 'SELECT 1',
        planId: '0'.repeat(32),
      },
      () => dbLogComment({ kind: 'panel' }),
    );
    expect(JSON.parse(tag)).toMatchObject({
      kind: 'panel',
      plan: '0'.repeat(32),
      route: 'services/{ServiceName}/+/manage/resources',
      frame_id: 'services/checkout/+/manage/resources',
      page_id: '+/manage/resources',
      query_route: 'hosts/{HostName}',
      query_frame_id: 'hosts/web-1',
      query_frame_document_id: 'hosts/{HostName}',
      node: 'token_cost/body/0',
    });
  });

  it('omits an empty identity field', () => {
    const tag = withNodeTelemetryContext(
      {
        nodeId: 'page/0',
        nodePath: () => 'page/0',
        nodeType: null,
        identity: { routeId: '+/detections', frameId: '+/detections', pageId: '' },
      },
      () => dbLogComment({ kind: 'panel' }),
    );
    const { route, frame_id, page_id } = JSON.parse(tag);
    expect({ route, frame_id, page_id }).toEqual({
      route: '+/detections',
      frame_id: '+/detections',
      page_id: undefined,
    });
  });

  it('writes the bucket width and window length of the query context in whole seconds', () => {
    const tag = (dbContext: {
      timerangeStart?: number;
      timerangeEnd?: number;
      bucketSeconds?: number;
    }) =>
      JSON.parse(
        withNodeTelemetryContext(
          { nodeId: 'page/0', nodePath: () => 'page/0', nodeType: null, dbContext },
          () => dbLogComment({ kind: 'panel' }),
        ),
      );
    const fields = ({ bucket_seconds, window_seconds }: Record<string, unknown>) => ({
      bucket_seconds,
      window_seconds,
    });
    expect({
      both: fields(tag({ timerangeStart: 0, timerangeEnd: 86_400_500, bucketSeconds: 300 })),
      windowOnly: fields(tag({ timerangeStart: 1_000, timerangeEnd: 3_601_000 })),
      neither: fields(tag({})),
    }).toEqual({
      both: { bucket_seconds: 300, window_seconds: 86_400 },
      windowOnly: { bucket_seconds: undefined, window_seconds: 3_600 },
      neither: { bucket_seconds: undefined, window_seconds: undefined },
    });
  });

  it('restates relayed bucket and window seconds that are non-negative integers', () => {
    const relayed = (bucket_seconds: unknown, window_seconds: unknown) =>
      relayedAttribution(JSON.stringify({ app: 'noemata', bucket_seconds, window_seconds }));
    expect({
      accepted: relayed(60, 0),
      wrongType: relayed('60', true),
      negative: relayed(-60, -1),
      fractional: relayed(1.5, 3_600.25),
    }).toEqual({
      accepted: { bucket_seconds: 60, window_seconds: 0 },
      wrongType: {},
      negative: {},
      fractional: {},
    });
    expect(JSON.parse(dbLogComment({ kind: 'panel' }, relayed(300, 86_400)))).toMatchObject({
      bucket_seconds: 300,
      window_seconds: 86_400,
    });
  });

  it('restates a relayed attribution in place of the ambient one', () => {
    createTelemetryResource('server', { 'service.name': 'noemata-test' });
    const relayed = withComponentContext('api', () =>
      dbLogComment(
        { kind: 'panel' },
        relayedAttribution(
          JSON.stringify({
            app: 'noemata',
            kind: 'panel',
            plan: 'abc',
            frame_id: 'services',
            query_frame_id: 'hosts/web-1',
            route_instance: 'services',
            instance: 'browser-instance',
            component: 'scheduler',
          }),
        ),
      ),
    );
    expect(JSON.parse(relayed)).toEqual({
      app: 'noemata',
      component: 'api',
      kind: 'panel',
      plan: 'abc',
      frame_id: 'services',
      query_frame_id: 'hosts/web-1',
      service: 'noemata-test',
      instance: expect.any(String),
    });
  });

  it('reads no attribution from a tag that is not Noemata JSON or carries bad values', () => {
    expect([
      relayedAttribution(null),
      relayedAttribution('not json'),
      relayedAttribution('[1]'),
      relayedAttribution(JSON.stringify({ app: 'other', plan: 'abc' })),
      relayedAttribution(
        JSON.stringify({ app: 'noemata', plan: 7, node: '', frame: 'x'.repeat(513) }),
      ),
    ]).toEqual([{}, {}, {}, {}, {}]);
  });
});
