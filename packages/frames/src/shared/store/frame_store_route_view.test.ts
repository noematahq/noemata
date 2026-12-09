import { describe, expect, it } from 'vitest';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameDefinitionOverride } from '@noemata/frames-schema/override/frame_definition_override.ts';
import { pathToPageId } from '@noemata/frames-store/get_frame_paths.ts';
import { specWhere } from '../testing/compile_view.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { authoredExpression } from '../testing/predicate_text.ts';
import type { FrameStore, RouteView, RouteViewTarget } from './frame_store.ts';
import { UnboundRouteParamsError } from './frame_store_errors.ts';

const SPANS: FrameDefinition['view'] = {
  tables: { spans: { table: { from: 'otel_traces', timestamp: 'Timestamp' } } },
};

const PAGE = { title: 'Page', page: { '@block/fragment': null } };

async function servicesStore(): Promise<FrameStore> {
  const fixture = await createFrameFixture({
    '@frames/services/index.frame.json': { scope: { where: "Tier = 'backend'" }, view: SPANS },
    '@frames/services/{ServiceName}/index.frame.json': {
      scope: { params: { ServiceName: 'service_name' } },
      view: SPANS,
    },
    // The concrete override inherits the matched route's ServiceName value.
    '@frames/services/redis/index.frame.json': { view: SPANS },
  });
  return fixture.store();
}

/** Serializes the route, table filters, and bound SQL parameters. */
function serializeRouteView({ route, invocation }: RouteView) {
  return {
    frame: route.viewSourceId,
    where: Object.fromEntries(
      [...invocation.parameterized.relations.keys()].map((alias) => {
        const where = specWhere(invocation.parameterized, alias, clickhouseDialect);
        return [alias, where === undefined ? null : clickhouseDialect.render(where).sql];
      }),
    ),
    params: invocation.values.params,
  };
}

async function resolve(store: FrameStore, target: RouteViewTarget) {
  return serializeRouteView(await store.resolveRouteView(target));
}

describe('FrameStore.resolveRouteView', () => {
  it('applies scope filters and params for route and frame id targets', async () => {
    const store = await servicesStore();
    const checkout = {
      frame: 'services/{ServiceName}',
      where: { spans: "service_name = {ServiceName:String} AND Tier = 'backend'" },
      params: { ServiceName: 'checkout' },
    };
    expect({
      route: await resolve(store, {
        route: { id: 'services/{ServiceName}', params: { ServiceName: 'checkout' } },
      }),
      frame: await resolve(store, { frame: { id: 'services/checkout', query: {} } }),
    }).toEqual({ route: checkout, frame: checkout });
  });

  it('applies the `scope.where` and `scope.inherit` of a frame overlay', async () => {
    const files = {
      '@frames/services/index.frame.json': { scope: { where: "Tier = 'backend'" }, view: SPANS },
      '@frames/services/{ServiceName}/index.frame.json': {
        scope: { params: { ServiceName: 'service_name' }, where: "Env = 'prod'" },
        view: SPANS,
      },
    } satisfies Record<string, FrameDefinition>;
    const spansWhere = async (overlays: Record<string, FrameDefinitionOverride>) => {
      const store = (await createFrameFixture({ ...files, ...overlays })).store();
      const instance = { id: 'services/checkout', query: {} };
      return (await resolve(store, { frame: instance })).where.spans;
    };
    expect({
      base: await spansWhere({}),
      where: await spansWhere({
        '@frames/services/index.frame.overrides.json': { scope: { where: "Tier = 'cache'" } },
      }),
      inherit: await spansWhere({
        '@frames/services/{ServiceName}/index.frame.overrides.json': {
          scope: { inherit: false },
        },
      }),
    }).toEqual({
      base: "service_name = {ServiceName:String} AND Tier = 'backend' AND Env = 'prod'",
      where: "service_name = {ServiceName:String} AND Tier = 'cache' AND Env = 'prod'",
      inherit: "service_name = {ServiceName:String} AND Env = 'prod'",
    });
  });

  it('binds the host frame ID for a table whose scalar reads it', async () => {
    const detections: FrameDefinition['view'] = {
      tables: {
        detections: {
          table: {
            from: 'otel_logs',
            where: 'FrameId = frame',
            with: { frame: { identifier: '_host_frame_id' } },
            disable_auto_scope: true,
          },
        },
      },
    };
    const store = (
      await createFrameFixture({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: ['ServiceName'] },
          view: detections,
        },
      })
    ).store();

    const { invocation } = await store.resolveRouteView({
      frame: { id: 'services/checkout', query: {} },
    });
    const frame = invocation.parameterized.relations.get('detections')?.scalars.get('frame');
    expect({
      host: invocation.parameters._host_frame_id,
      frame:
        frame !== undefined && 'expression' in frame
          ? authoredExpression(frame.expression)
          : undefined,
    }).toEqual({
      host: 'services/checkout',
      frame: { kind: 'identifier', body: '_host_frame_id' },
    });
  });

  it('shares one parameterized view between routes with the same view node and scope', async () => {
    const store = (
      await createFrameFixture({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: { ServiceName: 'service_name' } },
          view: SPANS,
        },
        '@frames/services/{ServiceName}/errors.page.json': PAGE,
      })
    ).store();
    const service = await store.resolveRouteView({ frame: { id: 'services/checkout', query: {} } });
    const errors = await store.resolveRouteView({
      frame: { id: 'services/cart/errors', query: {} },
    });
    expect({
      routes: [service.route.routeId, errors.route.routeId],
      shared: service.invocation.parameterized === errors.invocation.parameterized,
      params: [service.invocation.values.params, errors.invocation.values.params],
    }).toEqual({
      routes: ['services/{ServiceName}', 'services/{ServiceName}/errors'],
      shared: true,
      params: [{ ServiceName: 'checkout' }, { ServiceName: 'cart' }],
    });
  });

  it('binds route params through a concrete override', async () => {
    const store = await servicesStore();
    const redis = {
      frame: 'services/redis',
      where: { spans: "service_name = {ServiceName:String} AND Tier = 'backend'" },
      params: { ServiceName: 'redis' },
    };
    expect({
      route: await resolve(store, { route: { id: 'services/redis', params: {} } }),
      frame: await resolve(store, { frame: { id: 'services/redis', query: {} } }),
    }).toEqual({ route: redis, frame: redis });
  });

  it('resolves a route with params to the same route as its frame ID', async () => {
    const store = (
      await createFrameFixture({
        '@frames/services/{ServiceName}/index.frame.json': {
          scope: { params: { ServiceName: 'service_name' } },
          view: SPANS,
        },
        '@frames/services/redis/index.frame.json': { view: SPANS },
        '@frames/services/{ServiceName}/+/detections/{Workflow}/index.frame.json': {
          scope: { params: { Workflow: 'workflow' } },
          view: SPANS,
        },
        '@frames/services/{ServiceName}/+/detections/{Workflow}/index.page.json': PAGE,
        '@frames/+/detections/errors/index.page.json': PAGE,
        '@frames/+/report/index.page.json': PAGE,
        '@frames/+/manage/resources/{ResourceName}/index.frame.json': {
          scope: { params: { ResourceName: 'resource_name' } },
          view: SPANS,
        },
        '@frames/+/manage/resources/{ResourceName}/index.page.json': PAGE,
        '@frames/+/manage/resources/new/index.frame.json': { view: SPANS },
        '@frames/+/manage/resources/new/index.page.json': PAGE,
      })
    ).store();
    const identity = async (target: RouteViewTarget) => {
      const { route, invocation } = await store.resolveRouteView(target);
      return {
        routeId: route.routeId,
        matchedPath: route.matchedPath,
        frameId: route.frameId,
        host: invocation.values.hostFrameId,
        pageId: route.rootDoc.kind === 'page_definition' ? pathToPageId(route.rootDoc.path) : null,
        viewSourceId: route.viewSourceId,
        params: route.params,
      };
    };
    const pairs = {
      concreteOverride: [
        { route: { id: 'services/{ServiceName}', params: { ServiceName: 'redis' } } },
        { frame: { id: 'services/redis', query: {} } },
      ],
      encodedValue: [
        { route: { id: 'services/{ServiceName}', params: { ServiceName: 'default,otel_traces' } } },
        { frame: { id: 'services/default%2Cotel_traces', query: {} } },
      ],
      inherited: [
        { route: { id: 'services/{ServiceName}/+/report', params: { ServiceName: 'checkout' } } },
        { frame: { id: 'services/checkout/+/report', query: {} } },
      ],
      staticLayerPage: [
        {
          route: {
            id: 'services/{ServiceName}/+/detections/errors',
            params: { ServiceName: 'checkout' },
          },
        },
        { frame: { id: 'services/checkout/+/detections/errors', query: {} } },
      ],
      staticFolder: [
        { route: { id: '+/manage/resources/{ResourceName}', params: { ResourceName: 'new' } } },
        { frame: { id: '+/manage/resources/new', query: {} } },
      ],
    } satisfies Record<string, [RouteViewTarget, RouteViewTarget]>;
    const resolved = Object.fromEntries(
      await Promise.all(
        Object.entries(pairs).map(async ([name, targets]) => {
          const [route, frame] = await Promise.all(targets.map(identity));
          return [name, { route, frame }] as const;
        }),
      ),
    );
    const expected = {
      // A concrete override frame without a page beside it renders no page.
      concreteOverride: {
        routeId: 'services/{ServiceName}',
        matchedPath: 'services/redis',
        frameId: 'services/redis',
        host: 'services/redis',
        pageId: null,
        viewSourceId: 'services/redis',
        params: { ServiceName: 'redis' },
      },
      encodedValue: {
        routeId: 'services/{ServiceName}',
        matchedPath: 'services/{ServiceName}',
        frameId: 'services/default%2Cotel_traces',
        host: 'services/default%2Cotel_traces',
        pageId: null,
        viewSourceId: 'services/{ServiceName}',
        params: { ServiceName: 'default,otel_traces' },
      },
      inherited: {
        routeId: 'services/{ServiceName}/+/report',
        matchedPath: 'services/{ServiceName}/+/report',
        frameId: 'services/checkout/+/report',
        host: 'services/checkout',
        pageId: '+/report',
        viewSourceId: 'services/{ServiceName}',
        params: { ServiceName: 'checkout' },
      },
      // The root layer's static page beats the host layer's `{Workflow}` page,
      // and its folder binds `Workflow` as a folder beside `{Workflow}` does.
      staticLayerPage: {
        routeId: 'services/{ServiceName}/+/detections/{Workflow}',
        matchedPath: 'services/{ServiceName}/+/detections/errors',
        frameId: 'services/checkout/+/detections/errors',
        host: 'services/checkout',
        pageId: '+/detections/errors',
        viewSourceId: 'services/{ServiceName}/+/detections/{Workflow}',
        params: { ServiceName: 'checkout', Workflow: 'errors' },
      },
      // A static folder beside `{ResourceName}` binds the param.
      staticFolder: {
        routeId: '+/manage/resources/{ResourceName}',
        matchedPath: '+/manage/resources/new',
        frameId: '+/manage/resources/new',
        host: '',
        pageId: '+/manage/resources/new',
        viewSourceId: '+/manage/resources/new',
        params: { ResourceName: 'new' },
      },
    };
    expect(resolved).toEqual(
      Object.fromEntries(
        Object.entries(expected).map(([name, value]) => [name, { route: value, frame: value }]),
      ),
    );
  });

  it('uses a supplied {Name}-shaped value literally', async () => {
    const store = await servicesStore();
    expect(
      (
        await resolve(store, {
          route: { id: 'services/{ServiceName}', params: { ServiceName: '{ServiceName}' } },
        })
      ).params,
    ).toEqual({ ServiceName: '{ServiceName}' });
  });

  it('binds every param of the frame a nested concrete folder falls back to', async () => {
    const fixture = await createFrameFixture({
      '@frames/services/{ServiceName}/index.frame.json': {
        scope: { params: { ServiceName: 'service_name' } },
        view: SPANS,
      },
      '@frames/services/{ServiceName}/{Operation}/index.frame.json': {
        scope: { params: { Operation: 'span_name' } },
        view: SPANS,
      },
      // A page for one operation of one service, with no frame of its own.
      '@frames/services/redis/get/index.page.json': {
        title: 'GET',
        page: { '@block/fragment': null },
      },
      // An override for another operation, which still binds both params.
      '@frames/services/redis/set/index.frame.json': { view: SPANS },
    });
    const store = fixture.store();
    const both = {
      where: { spans: 'service_name = {ServiceName:String} AND span_name = {Operation:String}' },
    };
    expect({
      get: await resolve(store, { frame: { id: 'services/redis/get', query: {} } }),
      set: await resolve(store, { frame: { id: 'services/redis/set', query: {} } }),
    }).toEqual({
      get: {
        frame: 'services/{ServiceName}/{Operation}',
        ...both,
        params: { ServiceName: 'redis', Operation: 'get' },
      },
      set: {
        frame: 'services/redis/set',
        ...both,
        params: { ServiceName: 'redis', Operation: 'set' },
      },
    });
  });

  it('refuses a route with a {Name} segment and no value for it', async () => {
    const store = await servicesStore();
    const error = await store
      .resolveRouteView({ route: { id: 'services/{ServiceName}', params: {} } })
      .catch((caught: unknown) => caught);
    expect(UnboundRouteParamsError.is(error) ? [error.routeId, error.params] : error).toEqual([
      'services/{ServiceName}',
      ['ServiceName'],
    ]);
  });
});
