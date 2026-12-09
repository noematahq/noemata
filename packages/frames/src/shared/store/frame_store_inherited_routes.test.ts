import { describe, expect, it } from 'vitest';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import { serializeBoundScope } from '../testing/predicate_text.ts';
import { specWhere } from '../testing/compile_view.ts';
import { nextNotification } from '../testing/next_store_notification.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import type { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import type { FrameStore } from './frame_store.ts';

const EMPTY_PAGE: Block = { '@block/fragment': null };

function page(title: string): PageDefinition {
  return { title, page: EMPTY_PAGE };
}

function frame(table: string, scope?: FrameDefinition['scope']): FrameDefinition {
  return {
    ...(scope && { scope }),
    view: { tables: { [table]: { table: { from: 'otel_logs' } } } },
  };
}

const OBSERVED = 'startsWith(ObservedRoute, _host_frame_id)';
const SHOP = "ServiceNamespace = 'shop'";

/**
 * A service route whose parent filters to one namespace, and a root layer of
 * detections frames that replace the host's scope with their own.
 */
const WORKSPACE: Record<string, FrameFixtureFile> = {
  '@frames/services/index.frame.json': {
    ...frame('spans', { where: SHOP }),
    settings: { default_timerange: { from: 'now-4h' } },
  },
  '@frames/services/{ServiceName}/index.frame.json': frame('spans', { params: ['ServiceName'] }),
  '@frames/services/{ServiceName}/index.page.json': page('Service'),
  '@frames/+/detections/index.frame.json': frame('detections', { inherit: false, where: OBSERVED }),
  '@frames/+/detections/index.page.json': page('Detections'),
  '@frames/+/detections/{Workflow}/index.frame.json': frame('detections', {
    params: [{ Workflow: 'DetectionName' }],
  }),
  '@frames/+/detections/{Workflow}/index.page.json': page('Workflow'),
};

/**
 * Serializes the table filters of a route's parameterized view and the route's placeholder
 * values.
 */
function serializeView(route: ViewInvocationNode, table: string) {
  const where = specWhere(route.parameterized, table);
  return {
    where: where === undefined ? null : testDialect.render(where).sql,
    params: route.values.params,
  };
}

/**
 * The shared view of `routeId` over the route's own view source: the scope
 * record of its invocation and the comparisons a lookup applies.
 */
async function sharedView(store: FrameStore, routeId: string) {
  const { viewSourceId } = await store.resolveRoutePlan(routeId);
  const { view, equals } = await store.resolveSharedView(viewSourceId, routeId);
  return {
    ...serializeBoundScope({ scope: view.parameterized.scope, values: view.values }),
    equals,
  };
}

async function makeStore(extra: Record<string, FrameFixtureFile> = {}) {
  const files = await createFrameFixture({ ...WORKSPACE, ...extra });
  return { store: files.store(), files };
}

describe('FrameStore inherited routes', () => {
  it('renders under a host with the scope of a frame that does not inherit', async () => {
    const { store } = await makeStore();
    const resolved = await store.resolveView('services/checkout/+/detections');
    expect({
      routeId: resolved.matchedPath,
      frameId: resolved.page.route.frameId,
      document: resolved.page.document.path,
      title: resolved.title,
      params: resolved.page.params,
      view: serializeView(resolved.page.invocation, 'detections'),
    }).toEqual({
      routeId: 'services/{ServiceName}/+/detections',
      frameId: 'services/checkout/+/detections',
      document: '@frames/+/detections/index.page.json',
      title: 'Detections',
      params: { ServiceName: 'checkout' },
      view: {
        where: OBSERVED,
        params: { ServiceName: 'checkout' },
      },
    });
  });

  it('compares the params of frames below the cut to their columns', async () => {
    const { store } = await makeStore();
    const resolved = await store.resolveView('services/checkout/+/detections/errors');
    expect(serializeView(resolved.page.invocation, 'detections')).toEqual({
      where: `DetectionName = {Workflow:String} AND ${OBSERVED}`,
      params: { ServiceName: 'checkout', Workflow: 'errors' },
    });
  });

  it('binds an empty host at the workspace root', async () => {
    const { store } = await makeStore();
    const resolved = await store.resolveView('+/detections');
    expect(serializeView(resolved.page.invocation, 'detections')).toEqual({
      where: OBSERVED,
      params: {},
    });
  });

  describe('a layer that inherits', () => {
    const inheriting = {
      '@frames/+/logs/index.frame.json': frame('logs'),
      '@frames/+/logs/index.page.json': page('Logs'),
      '@frames/+/notes/index.page.json': page('Notes'),
    };

    it("applies the host's scope, as a file at that path would", async () => {
      const { store } = await makeStore(inheriting);
      const resolved = await store.resolveView('services/checkout/+/logs');
      expect(serializeView(resolved.page.invocation, 'logs')).toEqual({
        where: `ServiceName = {ServiceName:String} AND ${SHOP}`,
        params: { ServiceName: 'checkout' },
      });
    });

    it("renders a page with no frame below `+` over the host's view", async () => {
      const { store } = await makeStore(inheriting);
      const resolved = await store.resolveView('services/checkout/+/notes');
      expect({
        document: resolved.page.document.path,
        tables: [...resolved.page.invocation.parameterized.relations.keys()],
      }).toEqual({ document: '@frames/+/notes/index.page.json', tables: ['spans'] });
    });

    it('renders under every matching host and once when inheritance is disabled', async () => {
      const { store } = await makeStore(inheriting);
      const routes = await Promise.all(
        ['+/logs', '+/notes', '+/detections', 'services/{ServiceName}'].map((id) =>
          store.inheritedTestRoutes(id),
        ),
      );
      expect(routes).toEqual([
        ['+/logs', 'services/{ServiceName}/+/logs'],
        ['services/{ServiceName}/+/notes'],
        ['+/detections'],
        ['services/{ServiceName}'],
      ]);
    });
  });

  it('renders a layer file that fails to load once, where its own route reports the error', async () => {
    const { store } = await makeStore({
      '@frames/+/broken/index.frame.json': frame('logs'),
      '@frames/+/broken/index.frame.overrides.json': '{ "view": ',
    });
    await expect(store.tryGetDocument('+/broken')).rejects.toThrow();
    expect(await store.inheritedTestRoutes('+/broken')).toEqual(['+/broken']);
  });

  it("opens at the host's window unless a frame below `+` declares its own", async () => {
    const { store } = await makeStore({
      '@frames/+/detections/{Workflow}/index.frame.json': {
        ...frame('detections', { params: [{ Workflow: 'DetectionName' }] }),
        settings: { default_timerange: { from: 'now-7d' } },
      },
    });
    const [listing, workflow] = await Promise.all([
      store.resolveSettings('services/checkout/+/detections'),
      store.resolveSettings('services/checkout/+/detections/errors'),
    ]);
    expect([listing, workflow]).toEqual([
      { default_timerange: { from: 'now-4h' } },
      { default_timerange: { from: 'now-7d' } },
    ]);
  });

  it("plans the host's params and the route's own, sampling both", async () => {
    const { store } = await makeStore();
    const plan = await store.resolveRoutePlan('services/{ServiceName}/+/detections/{Workflow}');
    expect(plan.params.map((param) => param.name)).toEqual(['ServiceName', 'Workflow']);
  });

  it("shares the host's values and frame ID with a sample of the route's own", async () => {
    const { store } = await makeStore();
    expect(await sharedView(store, 'services/checkout/+/detections/{Workflow}')).toEqual({
      params: {},
      bindings: { ServiceName: 'checkout' },
      where: [OBSERVED],
      frameId: 'services/checkout/+/detections/%7BWorkflow%7D',
      hostFrameId: 'services/checkout',
      equals: {},
    });
  });

  it('shares the host route up to its first unbound param', async () => {
    const { store } = await makeStore();
    const scope = await sharedView(store, 'services/{ServiceName}/+/detections/{Workflow}');
    expect(scope.hostFrameId).toBe('services');
  });

  it('keeps the frames above a cut out of the shared scope when the cutting frame binds a placeholder', async () => {
    const { store } = await makeStore({
      '@frames/+/by_workflow/{Workflow}/index.frame.json': frame('detections', {
        inherit: false,
        params: [{ Workflow: 'DetectionName' }],
        where: OBSERVED,
      }),
      '@frames/+/by_workflow/{Workflow}/index.page.json': page('By workflow'),
    });
    expect(await sharedView(store, 'services/checkout/+/by_workflow/{Workflow}')).toEqual({
      params: {},
      bindings: { ServiceName: 'checkout' },
      where: [],
      frameId: 'services/checkout/+/by_workflow/%7BWorkflow%7D',
      hostFrameId: 'services/checkout',
      equals: {},
    });
  });

  it('compares bound host parameters for nav expansion while respecting scope cuts', async () => {
    const { store } = await makeStore({
      '@frames/+/detections/index.frame.json': frame('detections', { where: OBSERVED }),
      '@frames/+/by_workflow/{Workflow}/index.frame.json': frame('detections', {
        inherit: false,
        params: [{ Workflow: 'DetectionName' }],
      }),
      '@frames/+/by_workflow/{Workflow}/index.page.json': page('By workflow'),
    });
    const scopes = await Promise.all([
      sharedView(store, 'services/checkout/+/detections/{Workflow}'),
      sharedView(store, 'services/checkout/+/by_workflow/{Workflow}'),
    ]);
    expect(scopes).toEqual([
      {
        params: {},
        bindings: { ServiceName: 'checkout' },
        where: [SHOP, OBSERVED],
        frameId: 'services/checkout/+/detections/%7BWorkflow%7D',
        hostFrameId: 'services/checkout',
        equals: { ServiceName: 'checkout' },
      },
      {
        params: {},
        bindings: { ServiceName: 'checkout' },
        where: [],
        frameId: 'services/checkout/+/by_workflow/%7BWorkflow%7D',
        hostFrameId: 'services/checkout',
        equals: {},
      },
    ]);
  });

  it('reloads an open inherited route when a deeper layer adds its serving file', async () => {
    const { store, files } = await makeStore();
    await store.resolveView('services/checkout/+/detections');
    const routeId = 'services/{ServiceName}/+/detections';
    expect(store.getRouteRevision(routeId)).toBe(0);

    const override = '@frames/services/{ServiceName}/+/detections/index.page.json';
    const notified = nextNotification(store);
    await files.write(override, page('Service detections'));
    await notified;

    expect(store.getRouteRevision(routeId)).toBe(1);
    const resolved = await store.resolveView('services/checkout/+/detections');
    expect([resolved.page.document.path, resolved.title]).toEqual([override, 'Service detections']);
  });

  it('validates each layer with its shallower host layers', async () => {
    const { store } = await makeStore({
      // Uses the root layer's frame and `{Workflow}` param.
      '@frames/services/{ServiceName}/+/detections/{Workflow}/index.page.json': page('Service'),
      // Borrows the host's view.
      '@frames/+/notes/index.page.json': page('Notes'),
      // A host's param belongs to the host's frame.
      '@frames/+/other/index.frame.json': frame('logs', { params: ['ServiceName'] }),
      '@frames/+/detections/+/nested/index.page.json': page('Nested'),
    });
    const report = await store.validateAll();
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '+/detections/+/nested': [
        '/ "@frames/+/detections/+/nested/index.page.json" is inside a nested inherited-route directory; inherited-route directories cannot nest',
      ],
      '+/other': [
        '/scope/params/0 Parameter "ServiceName" has no matching {ServiceName} segment introduced by this frame',
      ],
    });
  });

  it('rejects a layer param that a host route also binds', async () => {
    const { store } = await makeStore({
      '@frames/+/by_service/{ServiceName}/index.frame.json': frame('detections', {
        params: ['ServiceName'],
      }),
      '@frames/+/by_service/{ServiceName}/index.page.json': page('By service'),
    });
    const report = await store.validateAll();
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '+/by_service/{ServiceName}': [
        '/scope/params/0 Parameter "ServiceName" is already bound by a host route; rename the {ServiceName} segment',
      ],
    });
  });

  describe('breadcrumbs', () => {
    const crumbs = async (store: FrameStore, routePath: string) =>
      (await store.resolveView(routePath)).breadcrumbs.map(({ frameId, title, rendersPage }) => [
        frameId,
        title,
        rendersPage,
      ]);

    it("lead with the host's frames, then the frames below `+`", async () => {
      const { store } = await makeStore();
      expect(await crumbs(store, 'services/checkout/+/detections/errors')).toEqual([
        ['services', 'services', false],
        ['services/checkout', 'Service', true],
        ['services/checkout/+/detections', 'Detections', true],
      ]);
    });

    it('name only the frames below `+` at the workspace root', async () => {
      const { store } = await makeStore();
      expect(await crumbs(store, '+/detections/errors')).toEqual([
        ['+/detections', 'Detections', true],
      ]);
    });

    it('name only frames, like the crumbs of a file at that path', async () => {
      const { store } = await makeStore({
        '@frames/services/overview.page.json': page('Overview'),
      });
      // This flat page binds no `{ServiceName}`; `services` hosts it.
      expect(await crumbs(store, 'services/overview/+/detections')).toEqual([
        ['services', 'services', false],
      ]);
    });
  });

  it('keeps inherited routes out of navigation', async () => {
    const { store } = await makeStore();
    const ids: string[] = [];
    const visit = (nodes: ReturnType<FrameStore['getNavTree']>): void => {
      for (const node of nodes) {
        ids.push(node.id);
        visit(node.children);
        if (node.param) {
          ids.push(node.param.node.id);
          visit(node.param.node.children);
        }
      }
    };
    visit(store.getNavTree());
    expect(ids).toEqual(['services', 'services/{ServiceName}']);
  });
});
