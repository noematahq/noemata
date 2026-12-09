import { describe, expect, it } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import {
  createMockDBEngine,
  emptyMetadata,
} from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import type { DBViewMetadata, MultiValueLookupOptions } from '../db/db_view_metadata.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { resolveRouteParams, type HostSamples } from './resolve_route_params.ts';

const EMPTY_PAGE: Block = { '@block/fragment': null };

function frame(scope?: FrameDefinition['scope']): FrameDefinition {
  return { ...(scope && { scope }), view: { tables: { logs: { table: { from: 'otel_logs' } } } } };
}

type Row = Record<string, string>;

/**
 * Creates a mock DB engine whose value lookups return rows matching their
 * equality and exclusion filters. Records each lookup's columns and filters.
 */
function sampler(rows: Row[]) {
  const lookups: string[] = [];
  const engine = createMockDBEngine({
    metadata: () => ({
      ...emptyMetadata(),
      // Cast as the adapter does because `values` is overloaded for one or
      // several columns.
      values: (async ({ fields, equals, excludes, limit }: MultiValueLookupOptions) => {
        const compared = Object.entries(equals ?? {});
        const excluded = Object.entries(excludes ?? {});
        lookups.push(
          [
            fields.join(','),
            ...compared.map(([column, value]) => `${column}=${value}`),
            ...excluded.map(([column, values]) => `${column} not in ${values.join('|')}`),
          ].join(' where '),
        );
        return rows
          .filter(
            (row) =>
              fields.every((field) => (row[field] ?? '') !== '') &&
              compared.every(([column, value]) => row[column] === value) &&
              excluded.every(([column, values]) => !values.includes(row[column] ?? '')),
          )
          .map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])))
          .slice(0, limit);
      }) as DBViewMetadata['values'],
    }),
  });
  return { engine, lookups };
}

describe('resolveRouteParams for inherited routes', () => {
  const files = {
    '@frames/services/{ServiceName}/index.frame.json': frame({ params: ['ServiceName'] }),
    '@frames/services/{ServiceName}/index.page.json': { title: 'Service', page: EMPTY_PAGE },
    '@frames/+/detections/index.frame.json': frame({
      where: 'startsWith(ObservedRoute, _host_frame_id)',
    }),
    '@frames/+/detections/{Workflow}/index.frame.json': frame({
      params: [{ Workflow: 'DetectionName' }],
    }),
    '@frames/+/detections/{Workflow}/index.page.json': { title: 'Workflow', page: EMPTY_PAGE },
  };
  const options = {
    timerange: { start: 0, end: 1 },
    signal: new AbortController().signal,
    hostSamples: null,
  };

  it('samples a host once for every inherited route under it in one run', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler([{ ServiceName: 'checkout', DetectionName: 'errors' }]);
    const hostSamples: HostSamples = new Map();
    const results = [];
    for (const routeId of [
      'services/{ServiceName}/+/detections/{Workflow}',
      'services/{ServiceName}/+/detections/{Workflow}',
    ]) {
      results.push(
        await resolveRouteParams({
          ...options,
          frameStore: store,
          dbEngine: engine,
          routeId,
          supplied: undefined,
          hostSamples,
        }),
      );
    }
    expect({ results, lookups }).toEqual({
      results: [
        { ServiceName: 'checkout', Workflow: 'errors' },
        { ServiceName: 'checkout', Workflow: 'errors' },
      ],
      lookups: [
        'ServiceName',
        'DetectionName where ServiceName=checkout',
        'DetectionName where ServiceName=checkout',
      ],
    });
  });

  it("samples the host's params from the host route, then the route's own", async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler([{ ServiceName: 'checkout', DetectionName: 'errors' }]);
    const params = await resolveRouteParams({
      ...options,
      frameStore: store,
      dbEngine: engine,
      routeId: 'services/{ServiceName}/+/detections/{Workflow}',
      supplied: undefined,
    });
    expect({ params, lookups }).toEqual({
      params: { ServiceName: 'checkout', Workflow: 'errors' },
      lookups: ['ServiceName', 'DetectionName where ServiceName=checkout'],
    });
  });

  it('keeps a supplied host param and samples only the rest', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler([
      { ServiceName: 'checkout', DetectionName: 'latency' },
      { ServiceName: 'cart', DetectionName: 'errors' },
    ]);
    const params = await resolveRouteParams({
      ...options,
      frameStore: store,
      dbEngine: engine,
      routeId: 'services/{ServiceName}/+/detections/{Workflow}',
      supplied: { ServiceName: 'cart' },
    });
    expect({ params, lookups }).toEqual({
      params: { ServiceName: 'cart', Workflow: 'errors' },
      lookups: ['DetectionName where ServiceName=cart'],
    });
  });

  it('reports no params when the host has no value to sample', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine } = sampler([{ DetectionName: 'errors' }]);
    expect(
      await resolveRouteParams({
        ...options,
        frameStore: store,
        dbEngine: engine,
        routeId: 'services/{ServiceName}/+/detections/{Workflow}',
        supplied: undefined,
      }),
    ).toBeNull();
  });
});

describe('resolveRouteParams for routes with several params', () => {
  const files = {
    '@frames/k8s/{K8sNamespaceName}/index.frame.json': frame({ params: ['K8sNamespaceName'] }),
    '@frames/k8s/{K8sNamespaceName}/pods/{K8sPodName}/index.frame.json': frame({
      params: ['K8sPodName'],
    }),
    '@frames/k8s/{K8sNamespaceName}/pods/{K8sPodName}/index.page.json': {
      title: 'Pod',
      page: EMPTY_PAGE,
    },
  };
  const options = {
    routeId: 'k8s/{K8sNamespaceName}/pods/{K8sPodName}',
    timerange: { start: 0, end: 1 },
    signal: new AbortController().signal,
    hostSamples: null,
  };
  const rows = [
    { K8sNamespaceName: 'default', K8sPodName: '' },
    { K8sNamespaceName: 'kube-system', K8sPodName: 'coredns-5d78c9869d-x2k4p' },
    { K8sNamespaceName: 'otel-demo', K8sPodName: 'accounting-7c9bccbc66-g5wkn' },
  ];

  it('samples correlated params from one row in one lookup', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler(rows);
    const params = await resolveRouteParams({
      ...options,
      frameStore: store,
      dbEngine: engine,
      supplied: undefined,
    });
    expect({ params, lookups }).toEqual({
      params: { K8sNamespaceName: 'kube-system', K8sPodName: 'coredns-5d78c9869d-x2k4p' },
      lookups: ['K8sNamespaceName,K8sPodName'],
    });
  });

  it('samples the rest from rows matching a supplied param', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler(rows);
    const params = await resolveRouteParams({
      ...options,
      frameStore: store,
      dbEngine: engine,
      supplied: { K8sNamespaceName: 'otel-demo' },
    });
    expect({ params, lookups }).toEqual({
      params: { K8sNamespaceName: 'otel-demo', K8sPodName: 'accounting-7c9bccbc66-g5wkn' },
      lookups: ['K8sPodName where K8sNamespaceName=otel-demo'],
    });
  });

  it('reports no params when no row matches the supplied params', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine } = sampler(rows);
    expect(
      await resolveRouteParams({
        ...options,
        frameStore: store,
        dbEngine: engine,
        supplied: { K8sNamespaceName: 'default' },
      }),
    ).toBeNull();
  });
});

describe('resolveRouteParams for patterns with concrete overrides', () => {
  const files = {
    '@frames/services/{ServiceName}/index.frame.json': frame({ params: ['ServiceName'] }),
    '@frames/services/{ServiceName}/index.page.json': {
      title: 'Service',
      routes: { default: 'overview', children: { overview: { title: 'Overview', ...EMPTY_PAGE } } },
      page: EMPTY_PAGE,
    },
    '@frames/services/ad/index.frame.json': frame({ params: ['ServiceName'] }),
    '@frames/services/ad/index.page.json': { title: 'Ad', page: EMPTY_PAGE },
    '@frames/services/checkout/index.frame.json': frame({ params: ['ServiceName'] }),
  };
  const options = {
    routeId: 'services/{ServiceName}/overview',
    supplied: undefined,
    timerange: { start: 0, end: 1 },
    signal: new AbortController().signal,
    hostSamples: null,
  };

  it('excludes values used by concrete routes', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler([
      { ServiceName: 'ad' },
      { ServiceName: 'checkout' },
      { ServiceName: 'cart' },
    ]);
    const params = await resolveRouteParams({ ...options, frameStore: store, dbEngine: engine });
    expect({ params, lookups }).toEqual({
      params: { ServiceName: 'cart' },
      lookups: ['ServiceName where ServiceName not in ad|checkout'],
    });
  });

  it('samples an override when no other value has rows', async () => {
    const store = await createMemoryFrameStore(files);
    const { engine, lookups } = sampler([{ ServiceName: 'ad' }, { ServiceName: 'checkout' }]);
    const params = await resolveRouteParams({ ...options, frameStore: store, dbEngine: engine });
    expect({ params, lookups }).toEqual({
      params: { ServiceName: 'ad' },
      lookups: ['ServiceName where ServiceName not in ad|checkout', 'ServiceName'],
    });
  });
});
