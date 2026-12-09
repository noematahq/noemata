import { expect, test } from 'vitest';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createMockCommandRunner } from '../commands/testing/mock_command_runner.ts';
import { frameRuntimeRoute } from '../db/frame_runtime_route.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { PageRenderHost } from '../store/page_render_host.ts';
import {
  createTemplateRegistry,
  type ContextDocument,
  type TemplateRegistry,
} from '../templates/template_registry.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { emptyViewInstance } from '../view/model/view_instance_node.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { pageDocumentKind } from './page_document_kind.ts';
import { unresolvedPageInstance, type PageInstanceNode } from './page_instance_node.ts';
import type { RouteDocument } from './route_document.ts';

const DAY = { from: { value: -24, unit: 'hours' as const } };

const FILES: Record<string, FrameFixtureFile> = {
  '@frames/services/index.frame.json': {
    settings: { default_timerange: DAY },
    view: { tables: { services: { table: {} } } },
  },
  '@frames/services/{ServiceName}/index.frame.json': {
    scope: { params: [{ ServiceName: 'service_name' }] },
    view: { tables: { logs: { table: { from: 'otel_logs' } } } },
  },
  '@frames/services/{ServiceName}/index.page.json': {
    title: 'Service',
    page: { '@block/fragment': { '@block/use': './cards.templates.json#card' } },
  },
  '@frames/services/{ServiceName}/cards.templates.json': {
    templates: { blocks: { card: { reference: { '@block/fragment': null } } } },
  },
  '@frames/other.frame.json': { view: { tables: { spans: { table: {} } } } },
};

/** The facts of `page`, with its document named by kind and path and its view by its relations. */
function serialize(page: PageInstanceNode) {
  return {
    kind: page.kind,
    document: `${page.document.kind} ${page.document.path}`,
    relations: [...page.view.parameterized.relations.keys()],
    bound: page.view.invocation.values.params,
    contextDocuments: page.contextDocuments.map((source) => source.fileId),
    route: page.route,
    stateKey: page.stateKey,
    params: page.params,
    settings: page.settings,
    local: page.local,
    pageId: page.pageId,
  };
}

function renderHost(store: FrameStore): PageRenderHost {
  return new PageRenderHost(store, createMockDBEngine(), createMockCommandRunner());
}

/** The page and view instance nodes constructed while `run` resolves. */
async function constructions(run: () => Promise<unknown>): Promise<string> {
  const accounting = enableNodeAccounting();
  try {
    await run();
    const counts = { page_instance: 0, view_instance: 0 };
    for (const { kind, constructions: constructed } of accounting.report().totals) {
      if (kind === 'page_instance' || kind === 'view_instance') {
        counts[kind] += constructed;
      }
    }
    return `pages=${counts.page_instance} views=${counts.view_instance}`;
  } finally {
    disableNodeAccounting();
  }
}

test('a host builds the page instance of a page-served route from the facts the store resolves', async () => {
  const store = (await createFrameFixture(FILES)).store();
  try {
    using host = renderHost(store);
    using lease = await host.resolve('services/checkout', { tab: 'logs' });
    expect(serialize(lease.runtime.frame)).toEqual({
      kind: 'page_instance',
      document: 'page_definition @frames/services/{ServiceName}/index.page.json',
      relations: ['logs'],
      bound: { ServiceName: 'checkout' },
      contextDocuments: ['@frames/services/{ServiceName}/cards.templates.json'],
      route: {
        routeId: 'services/{ServiceName}',
        frameId: 'services/checkout',
        hostRouteId: 'services/{ServiceName}',
        hostFrameId: 'services/checkout',
        viewSourceId: 'services/{ServiceName}',
      },
      stateKey: 'services/checkout',
      // The undeclared query param `tab` is view state and not a param of the route.
      params: { ServiceName: 'checkout' },
      settings: { default_timerange: DAY },
      local: false,
      pageId: 'services/{ServiceName}',
    });
  } finally {
    store.dispose();
  }
});

test('the page instance of a frame-served route holds the frame document and no page id', async () => {
  const store = (await createFrameFixture(FILES)).store();
  try {
    using host = renderHost(store);
    using lease = await host.resolve('other');
    expect(serialize(lease.runtime.frame)).toEqual({
      kind: 'page_instance',
      document: 'frame_definition @frames/other.frame.json',
      relations: ['spans'],
      bound: {},
      contextDocuments: [],
      route: {
        routeId: 'other',
        frameId: 'other',
        hostRouteId: 'other',
        hostFrameId: 'other',
        viewSourceId: 'other',
      },
      stateKey: 'other',
      params: {},
      settings: {},
      local: false,
      pageId: null,
    });
  } finally {
    store.dispose();
  }
});

test('the store resolves the facts of a page route and builds no instance node', async () => {
  const store = (await createFrameFixture(FILES)).store();
  try {
    const first = await store.resolveView('services/checkout');
    let second: Awaited<ReturnType<typeof store.resolveView>> | undefined;
    const built = await constructions(async () => {
      second = await store.resolveView('services/checkout');
    });
    expect({
      built,
      invocation: second!.page.invocation === first.page.invocation,
      document: second!.page.document === first.page.document,
      parameterized: second!.page.invocation.parameterized === first.page.invocation.parameterized,
    }).toEqual({
      built: 'pages=0 views=0',
      invocation: false,
      // The store keeps the document of the file and the parameterized view of the route pattern.
      document: true,
      parameterized: true,
    });
  } finally {
    store.dispose();
  }
});

test('a host builds the page instance of a route once until a file of the route changes', async () => {
  const files = await createFrameFixture(FILES);
  const store = files.store();
  try {
    using host = renderHost(store);
    const resolve = async () => (await host.resolve('services/checkout'))[Symbol.dispose]();
    const first = await constructions(resolve);
    const again = await constructions(resolve);
    const afterUnrelated = await constructions(async () => {
      await files.write('@frames/other.frame.json', {
        view: { tables: { traces: { table: {} } } },
      });
      await resolve();
    });
    const afterPage = await constructions(async () => {
      await files.write('@frames/services/{ServiceName}/index.page.json', {
        title: 'Service',
        page: { '@block/fragment': [] },
      });
      await resolve();
    });
    const againAfterEdit = await constructions(resolve);
    expect({ first, again, afterUnrelated, afterPage, againAfterEdit }).toEqual({
      first: 'pages=1 views=1',
      again: 'pages=0 views=0',
      afterUnrelated: 'pages=0 views=0',
      afterPage: 'pages=1 views=1',
      againAfterEdit: 'pages=0 views=0',
    });
  } finally {
    store.dispose();
  }
});

test('a page instance builds its template registry on the first read and its readers share it', async () => {
  const store = (await createFrameFixture(FILES)).store();
  const accounting = enableNodeAccounting();
  try {
    using host = renderHost(store);
    const lease = await host.resolve('services/checkout');
    const page = lease.runtime.frame;
    const built: TemplateRegistry[] = [];
    const build = (
      document: RouteDocument,
      contextDocuments: readonly ContextDocument[],
    ): TemplateRegistry => {
      const registry = createTemplateRegistry(document, contextDocuments);
      built.push(registry);
      return registry;
    };
    const first = page.templates(build);
    const second = page.templates(build);
    expect({
      shared: second === first,
      built: built.map((registry) => registry === first),
      fileId: first.fileId,
      card: first.has('@frames/services/{ServiceName}/cards.templates.json#/block/card'),
      reads: accounting
        .report()
        .methods.filter(({ className }) => className === 'PageInstanceNode')
        .map(({ method, calls, computed }) => ({ method, calls, computed })),
    }).toEqual({
      shared: true,
      built: [true],
      fileId: '@frames/services/{ServiceName}/index.page.json',
      card: true,
      reads: [{ method: 'templates', calls: 2, computed: 1 }],
    });

    // The host disposes the instance with its entry, which releases the registry.
    lease[Symbol.dispose]();
    host[Symbol.dispose]();
    expect(page.disposed).toBe(true);
    expect(() => page.templates(build)).toThrow(NodeHostDisposedError);
  } finally {
    disableNodeAccounting();
    store.dispose();
  }
});

test('the definition of a page instance is the definition node of its document', async () => {
  const store = (await createFrameFixture(FILES)).store();
  try {
    using host = renderHost(store);
    using lease = await host.resolve('services/checkout');
    const page = lease.runtime.frame;
    expect(page.definition).toBe(page.document.definitionNode);
  } finally {
    store.dispose();
  }
});

test('an unresolved page instance holds the facts it is given and no params, settings or page id', () => {
  const document = documentFromDefinition(
    pageDocumentKind,
    { title: 'Notes', page: { '@block/fragment': null } },
    { path: '@frames/notes.page.json' },
  );
  const view = emptyViewInstance(TEST_NODE_HOST);
  const route = frameRuntimeRoute({
    routeId: 'services/{ServiceName}',
    frameId: 'services/checkout',
    hostFrameId: 'services/checkout',
    viewSourceId: 'services/{ServiceName}',
  });
  const page = unresolvedPageInstance(
    { document, view, contextDocuments: [], route, stateKey: 'notes' },
    TEST_NODE_HOST,
  );
  expect({
    ...serialize(page),
    host: page.host === TEST_NODE_HOST,
    view: page.view === view,
    route: page.route === route,
    definition: page.definition === document.definitionNode,
  }).toEqual({
    kind: 'page_instance',
    document: 'page_definition @frames/notes.page.json',
    relations: [],
    bound: {},
    contextDocuments: [],
    route: true,
    stateKey: 'notes',
    params: {},
    settings: {},
    local: false,
    // A page instance that no store resolved shows no workspace page.
    pageId: null,
    host: true,
    view: true,
    definition: true,
  });
});
