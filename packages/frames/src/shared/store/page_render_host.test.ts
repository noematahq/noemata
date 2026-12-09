import { describe, it, expect, vi } from 'vitest';
import { tableFromArrays } from '@uwdata/flechette';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { Table } from '@noemata/table/table.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../blocks/nodes/testing/create_test_engine.ts';
import { createMockCommandRunner } from '../commands/testing/mock_command_runner.ts';
import type { PageRuntime } from '../db/frame_resolver.ts';
import type { QueryOptions } from '../db/query_options.ts';
import { STANDALONE_DOCUMENT } from '../document/standalone_document.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { createTemplateRegistry } from '../templates/template_registry.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { FrameStore } from './frame_store.ts';
import { PageRenderHost, ROUTE_CACHE_LIMIT } from './page_render_host.ts';

function frameFile(table: string): string {
  const view: ViewDefinition = { tables: { [table]: { table: {} } } };
  const frame: FrameDefinition = { view };
  return JSON.stringify(frame);
}

/**
 * A host over the given files, with the count of the runtimes it built. A
 * host discovers the view instance of each runtime it builds, so the count is
 * the engine's discoveries.
 */
async function setup(files: Record<string, string>) {
  const fileMap = await createFrameFixture(files);
  const store = fileMap.store();
  const discovered: ViewInstanceNode[] = [];
  const engine = createMockDBEngine({
    discover: async (instance) => {
      // A discovery reads the database, so it settles after the resolve's own steps.
      await new Promise((resolve) => setTimeout(resolve, 0));
      discovered.push(instance);
      return instance;
    },
  });
  return {
    store,
    files: fileMap,
    engine,
    host: new PageRenderHost(store, engine, createMockCommandRunner()),
    builds: () => discovered.length,
    discovered,
  };
}

/** Whether the instance nodes of `runtime` were disposed. */
function disposal(runtime: PageRuntime): { page: boolean; view: boolean } {
  return { page: runtime.frame.disposed, view: runtime.frame.view.disposed };
}

function relations(runtime: PageRuntime): string[] {
  return [...runtime.frame.view.lowered.relations.keys()];
}

describe('PageRenderHost', () => {
  it("resolves the engine with the route's page instance once its view is discovered", async () => {
    const {
      host: scoped,
      store,
      engine,
      discovered,
    } = await setup({
      '@frames/root.frame.json': frameFile('requests'),
    });
    using host = scoped;

    using lease = await host.resolve('root');
    const { runtime } = lease;

    expect({
      engine: runtime.engine === engine,
      kind: runtime.frame.kind,
      discovered: discovered.map((instance) => instance === runtime.frame.view),
      owners: [runtime.frame.host === host, runtime.frame.view.host === host],
      route: runtime.frame.route,
      stateKey: runtime.frame.stateKey,
    }).toEqual({
      engine: true,
      kind: 'page_instance',
      discovered: [true],
      owners: [true, true],
      route: (await store.resolveView('root')).page.route,
      stateKey: 'root',
    });
  });

  it('builds one runtime per route and reuses it across resolves', async () => {
    const { host: scoped, builds } = await setup({
      '@frames/a.frame.json': frameFile('requests'),
      '@frames/b.frame.json': frameFile('logs'),
    });
    using host = scoped;

    using first = await host.resolve('a');
    using second = await host.resolve('a');
    using other = await host.resolve('b');

    expect({
      reused: second.runtime === first.runtime,
      distinct: other.runtime !== first.runtime,
      builds: builds(),
    }).toEqual({ reused: true, distinct: true, builds: 2 });
  });

  it('disposes an unleased entry at the store update that changes its route', async () => {
    const {
      host: scoped,
      files,
      builds,
    } = await setup({
      '@frames/root.frame.json': frameFile('requests'),
      '@frames/other.frame.json': frameFile('spans'),
    });
    using host = scoped;
    const before = await host.resolve('root');
    // A lease reads no runtime from a disposed entry, so the test keeps the runtime.
    const { runtime } = before;
    // The edit below disposes the view node of the runtime, so its relations are read first.
    const relationsBefore = relations(runtime);
    before[Symbol.dispose]();

    await files.write('@frames/other.frame.json', frameFile('spans_v2'));
    const afterUnrelated = disposal(runtime);
    await files.write('@frames/root.frame.json', frameFile('logs'));
    const afterEdit = disposal(runtime);
    using after = await host.resolve('root');

    expect({
      afterUnrelated,
      afterEdit,
      before: relationsBefore,
      after: relations(after.runtime),
      builds: builds(),
    }).toEqual({
      afterUnrelated: { page: false, view: false },
      afterEdit: { page: true, view: true },
      before: ['requests'],
      after: ['logs'],
      builds: 2,
    });
  });

  it('keeps a retired entry alive until its last lease is released', async () => {
    const { host: scoped, files } = await setup({
      '@frames/root.frame.json': frameFile('requests'),
    });
    using host = scoped;
    const mounted = await host.resolve('root');
    const second = await host.resolve('root');
    const { runtime } = mounted;

    await files.write('@frames/root.frame.json', frameFile('logs'));
    using next = await host.resolve('root');
    // A mounted frame reads the kept values of the stale runtime until it adopts the next one.
    mounted.runtime.frame.templates(createTemplateRegistry);
    const leased = disposal(mounted.runtime);
    mounted[Symbol.dispose]();
    const oneOpen = disposal(mounted.runtime);
    second[Symbol.dispose]();

    expect({
      replaced: next.runtime !== runtime,
      leased,
      oneOpen,
      released: disposal(runtime),
      next: disposal(next.runtime),
    }).toEqual({
      replaced: true,
      leased: { page: false, view: false },
      oneOpen: { page: false, view: false },
      released: { page: true, view: true },
      next: { page: false, view: false },
    });
    expect(() => runtime.frame.templates(createTemplateRegistry)).toThrow(NodeHostDisposedError);
    expect(() => mounted.runtime).toThrow(NodeHostDisposedError);
  });

  it('keeps the view node of a retired entry undisposed until the entry is disposed', async () => {
    const {
      host: scoped,
      files,
      store,
    } = await setup({
      '@frames/root.frame.json': frameFile('requests'),
    });
    using host = scoped;
    const mounted = await host.resolve('root');
    const viewNode = mounted.runtime.frame.view.view;

    await files.write('@frames/root.frame.json', frameFile('logs'));
    // The mounted frame lowers the view of the stale runtime after the store replaced the view node.
    const leased = {
      replaced: (await store.getViewNode('root')) !== viewNode,
      disposed: viewNode.disposed,
      lowers: relations(mounted.runtime),
    };
    mounted[Symbol.dispose]();

    expect({ leased, released: viewNode.disposed }).toEqual({
      leased: { replaced: true, disposed: false, lowers: ['requests'] },
      released: true,
    });
  });

  it('does not cache a failed resolve', async () => {
    const { host: scoped, files } = await setup({});
    using host = scoped;

    await expect(host.resolve('root')).rejects.toThrow();

    await files.write('@frames/root.frame.json', frameFile('requests'));

    using resolved = await host.resolve('root');
    expect(relations(resolved.runtime)).toEqual(['requests']);
  });

  it('retires the least recently resolved entry past the cache limit', async () => {
    const ids = Array.from({ length: ROUTE_CACHE_LIMIT + 1 }, (_, i) => `f${i}`);
    const files = Object.fromEntries(ids.map((id) => [`@frames/${id}.frame.json`, frameFile(id)]));
    const { host: scoped, builds } = await setup(files);
    using host = scoped;

    // `f0` stays mounted and `f1` is released. The last id evicts `f0`, and
    // the second resolve of `f0` evicts `f1`.
    const mounted = await host.resolve('f0');
    const released = await host.resolve('f1');
    const runtimes = { mounted: mounted.runtime, released: released.runtime };
    released[Symbol.dispose]();
    for (const id of ids.slice(2)) {
      (await host.resolve(id))[Symbol.dispose]();
    }
    const afterFill = {
      mounted: disposal(runtimes.mounted),
      released: disposal(runtimes.released),
    };
    (await host.resolve(ids[ids.length - 1]))[Symbol.dispose]();
    const cached = builds();
    (await host.resolve('f0'))[Symbol.dispose]();
    const afterEvictedResolve = {
      builds: builds(),
      mounted: disposal(runtimes.mounted),
      released: disposal(runtimes.released),
    };
    mounted[Symbol.dispose]();

    expect({
      afterFill,
      cached,
      afterEvictedResolve,
      unmounted: disposal(runtimes.mounted),
    }).toEqual({
      afterFill: {
        mounted: { page: false, view: false },
        released: { page: false, view: false },
      },
      cached: ids.length,
      afterEvictedResolve: {
        builds: ids.length + 1,
        mounted: { page: false, view: false },
        released: { page: true, view: true },
      },
      unmounted: { page: true, view: true },
    });
  });

  it('retires an entry whose resolve raced an invalidation', async () => {
    const {
      host: scoped,
      files,
      builds,
    } = await setup({
      '@frames/root.frame.json': frameFile('requests'),
    });
    using host = scoped;

    // Edit while the first resolve is still in flight: the entry must not be
    // served as fresh, since its runtime may predate the edit.
    const inFlight = host.resolve('root');
    await files.write('@frames/root.frame.json', frameFile('logs'));
    const raced = await inFlight;
    const { runtime } = raced;
    const whileLeased = disposal(runtime);
    raced[Symbol.dispose]();
    const built = builds();

    // The raced entry was retired, so the next resolve builds again.
    (await host.resolve('root'))[Symbol.dispose]();

    expect({ whileLeased, released: disposal(runtime), built, rebuilt: builds() }).toEqual({
      whileLeased: { page: false, view: false },
      released: { page: true, view: true },
      built: 1,
      rebuilt: 2,
    });
  });

  it('resolves a route again when an update retired its view node during the resolve', async () => {
    const logs = (table: string): string =>
      JSON.stringify({ view: { tables: { logs: { table: { from: table } } } } });
    const {
      host: scoped,
      store,
      files,
    } = await setup({
      '@frames/views/logs.frame.json': logs('otel_logs'),
      '@frames/services.frame.json': JSON.stringify({
        view: { imports: { 'views/logs': { tables: ['logs'] } }, tables: {} },
      }),
    });
    using host = scoped;
    // The first panel keeps the imported view node undisposed through the lease of its importer.
    const first = await host.resolve('services');
    const stale = await store.getViewNode('views/logs');
    // The edit lands after the store read the view node of the second panel's
    // route and before the resolve returns, so the route records no dependency yet.
    const read = vi.spyOn(store.shared, 'getViewNode');
    read.mockImplementationOnce(async function (this: FrameStore, frame) {
      const view = await FrameStore.prototype.getViewNode.call(this, frame);
      await files.write('@frames/views/logs.frame.json', logs('otel_logs_v2'));
      return view;
    });

    using second = await host.resolve('views/logs');
    read.mockRestore();
    const resolved = second.runtime.frame.view.view;
    first[Symbol.dispose]();

    expect({
      stale: { read: resolved === stale, disposed: stale.disposed },
      second: disposal(second.runtime),
      relations: relations(second.runtime),
    }).toEqual({
      stale: { read: false, disposed: true },
      second: { page: false, view: false },
      relations: ['logs'],
    });
  });

  it('disposes every entry and the empty view with the host, whatever leases are open', async () => {
    const { host, store } = await setup({ '@frames/root.frame.json': frameFile('requests') });
    const lease = await host.resolve('root');
    const { runtime } = lease;
    const standalone = await host.standaloneRuntime('notes.md');
    const { emptyView } = host;

    host[Symbol.dispose]();
    lease[Symbol.dispose]();

    expect({
      entry: disposal(runtime),
      emptyView: emptyView.disposed,
      standaloneView: standalone.frame.view === emptyView,
    }).toEqual({ entry: { page: true, view: true }, emptyView: true, standaloneView: true });
    expect(() => host.resolve('root')).toThrow(NodeHostDisposedError);
    expect(() => host.resolvePage('root')).toThrow(NodeHostDisposedError);
    expect(() => host.standaloneRuntime('notes.md')).toThrow(NodeHostDisposedError);
    expect(() => host.emptyView).toThrow(NodeHostDisposedError);
    store.dispose();
  });

  it('retains no instance node through a lease that is kept after the disposal of the host', async () => {
    const { host, store } = await setup({ '@frames/root.frame.json': frameFile('requests') });
    const lease = await host.resolve('root');
    // The engine of the test keeps the view instances it discovered, so the test reads the page instance.
    const page = new WeakRef(lease.runtime.frame);

    host[Symbol.dispose]();
    await collectGarbage();

    expect(page.deref()).toBeUndefined();
    expect(() => lease.runtime).toThrow(NodeHostDisposedError);
    lease[Symbol.dispose]();
    store.dispose();
  });

  it("reuses a notebook's templates until the notebook or one of its template files changes", async () => {
    const templates = (text: string): string =>
      JSON.stringify({ templates: { blocks: { label: { reference: { '@block/text': text } } } } });
    const { host: scoped, files } = await setup({
      '@frames/docker/cards.templates.json': templates('label'),
      '@frames/docker/notes.md':
        '```block\n{ "@block/use": "./cards.templates.json#/block/label" }\n```',
    });
    using host = scoped;

    const first = await host.resolveNotebook('@frames/docker/notes.md');
    expect(first.contextDocuments.map((source) => source.fileId)).toEqual([
      '@frames/docker/cards.templates.json',
    ]);
    expect(await host.resolveNotebook('@frames/docker/notes.md')).toBe(first);

    await files.write('@frames/docker/cards.templates.json', templates('changed'));
    const next = await host.resolveNotebook('@frames/docker/notes.md');
    expect(next).not.toBe(first);
    expect(next.contextDocuments[0]?.templates).toEqual({
      blocks: { label: { reference: { '@block/text': 'changed' } } },
    });
  });

  it('pairs the engine with a page instance of the standalone document on its empty view', async () => {
    const { host: scoped, engine, discovered } = await setup({});
    using host = scoped;

    const runtime = await host.standaloneRuntime('.local/notebooks/notes.md');

    // The path scopes persisted state per notebook, so distinct paths never collide.
    expect({
      engine: runtime.engine === engine,
      kind: runtime.frame.kind,
      host: runtime.frame.host === host,
      document: runtime.frame.document === STANDALONE_DOCUMENT,
      view: runtime.frame.view === host.emptyView,
      discovered: discovered.map((instance) => instance === host.emptyView),
      relations: runtime.frame.view.lowered.relations.size,
      contextDocuments: runtime.frame.contextDocuments,
      route: runtime.frame.route,
      stateKey: runtime.frame.stateKey,
      params: runtime.frame.params,
      settings: runtime.frame.settings,
      pageId: runtime.frame.pageId,
    }).toEqual({
      engine: true,
      kind: 'page_instance',
      host: true,
      document: true,
      view: true,
      discovered: [true],
      relations: 0,
      contextDocuments: [],
      route: null,
      stateKey: '.local/notebooks/notes.md',
      params: {},
      settings: {},
      pageId: null,
    });

    runtime.frame[Symbol.dispose]();
    expect({ page: runtime.frame.disposed, emptyView: host.emptyView.disposed }).toEqual({
      page: true,
      emptyView: false,
    });
  });

  it('runs an @expr/query on a standalone runtime with no frame in the tree', async () => {
    const resultTable = Table.fromArrow(tableFromArrays({ n: Float64Array.from([3]) }));
    const engineQuery = vi.fn<(query: QueryFragment, options?: QueryOptions) => Promise<Table>>(
      async () => resultTable,
    );
    const fileMap = await createFrameFixture({});
    using host = new PageRenderHost(
      fileMap.store(),
      createMockDBEngine({ query: engineQuery }),
      createMockCommandRunner(),
    );
    const runtime = await host.standaloneRuntime('.local/notebooks/notes.md');

    // `createTestEngine` seeds the runtime on the engine root via the same
    // `seedRootFrameRuntime` the notebook panel uses for a frame-less notebook.
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);

    // No `@block/frame` anywhere — the query resolves the root standalone runtime.
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { result: { '@expr/query': 'SELECT count() AS n FROM spans' } },
        block: { '@block/text': { text: { '@expr/handlebars': '{{result}}' } } },
      },
    });

    expect(engineQuery).toHaveBeenCalledTimes(1);

    // The raw table reference passes through verbatim — an empty view injects no
    // CTEs, so the SQL is exactly what the cell authored.
    const [fragment] = engineQuery.mock.calls[0]!;
    const { sql } = toFragmentObject(fragment);
    expect(sql).toContain('spans');
    expect(sql).not.toMatch(/\bWITH\b/i);

    engine.dispose();
  });
});
