import { describe, expect, it, vi } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { NodeHostLease } from '@noemata/std/node_host_entry.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { relationResources } from '../db/resources/relation_resources.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { emptyViewInvocation } from '../view/model/view_invocation_node.ts';
import { UNSCOPED, viewScope } from '../view/model/view_scope.ts';
import { FrameStore } from './frame_store.ts';
import type { ResolvedNodeLease } from './resolved_node_host.ts';
import { ViewLookupHost } from './view_lookup_host.ts';
import { LookupViewRetiredError } from './view_lookup_host_errors.ts';

const LOGS = '@frames/views/logs.frame.json';
const RESOURCES = '@frames/views/logs/acceleration.resources.json';
const SERVICES = '@frames/services/index.frame.json';
const WORKFLOWS = '@frames/services/detectors.workflows.json';

function logs(timestamp: string): FrameDefinition {
  return { view: { tables: { logs: { table: { from: 'otel_logs', timestamp } } } } };
}

const IMPORTER: FrameDefinition = {
  view: { imports: { 'views/logs': { tables: ['logs'] } }, tables: {} },
};

const POD_COLUMN: ResourcesFileDefinition = {
  resources: {
    pod: {
      enabled: true,
      column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
    },
  },
};

function workflows(title: string): string {
  return JSON.stringify({
    workflows: {
      detector: {
        title,
        enabled: true,
        schedule: { every: '1m' },
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
    },
  });
}

const FILES = {
  [LOGS]: logs('Timestamp'),
  [RESOURCES]: POD_COLUMN,
  [SERVICES]: IMPORTER,
  [WORKFLOWS]: workflows('Detector'),
};

/** A scope that no route of the fixture reads a view under, so a view node has no entry for it. */
const OTHER_SCOPE = viewScope(testInterning.cached, { params: {}, bindings: ['other'], where: [] });

/** The lease that the store granted for a node that an entry in service holds. */
function granted(lease: ResolvedNodeLease): NodeHostLease {
  if (typeof lease === 'string') {
    throw new Error(`The store granted no lease: ${lease}.`);
  }
  return lease;
}

/** Whether `read` throws `NodeHostDisposedError`. */
function throwsDisposed(read: () => unknown): boolean {
  try {
    read();
    return false;
  } catch (error) {
    return NodeHostDisposedError.is(error);
  }
}

async function detector(store: FrameStore) {
  const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
  return entries.find((entry) => entry.path === WORKFLOWS)!.resolved;
}

describe('FrameStore resolved tier disposal', () => {
  it('disposes a view node with its parameterized views and resources at the update that replaces it', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const [view, importer] = await Promise.all([
      store.getViewNode('views/logs'),
      store.getViewNode('services'),
    ]);
    const parameterized = view.parameterize(UNSCOPED);
    const lowered = parameterized.lower();
    const relation = lowered.relations.get('logs')!;
    const [resource] = relationResources(view.relations.get('logs')!);
    const kept = {
      view: view.disposed,
      parameterized: parameterized.disposed,
      lowered: lowered.disposed,
      resource: resource!.disposed,
      host: resource!.host === view.host && parameterized.host === view.host,
    };

    // The services frame imports the logs frame, so the update replaces both view nodes.
    await files.write(LOGS, logs('TimeUnix'));

    expect({
      kept,
      disposed: {
        view: view.disposed,
        importer: importer.disposed,
        parameterized: parameterized.disposed,
        lowered: lowered.disposed,
        resource: resource!.disposed,
      },
      keptRead: view.closure.size,
      builds: {
        parameterize: throwsDisposed(() => view.parameterize(OTHER_SCOPE)),
        lower: throwsDisposed(() => parameterized.lower()),
        levelScalars: throwsDisposed(() =>
          lowered.levelScalars(testDialect, () => {
            throw new Error('The build of a disposed view ran.');
          }),
        ),
        preparation: throwsDisposed(() => relation.preparation),
        driverFacts: throwsDisposed(() => resource!.driverFacts(() => ({}))),
      },
      replaced: (await store.getViewNode('views/logs')) !== view,
    }).toEqual({
      kept: { view: false, parameterized: false, lowered: false, resource: false, host: true },
      disposed: { view: true, importer: true, parameterized: true, lowered: true, resource: true },
      keptRead: 1,
      builds: {
        parameterize: true,
        lower: true,
        levelScalars: true,
        preparation: true,
        driverFacts: true,
      },
      replaced: true,
    });
    store.dispose();
  });

  it('keeps a leased view node and the view nodes it imports until the lease is released', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const [view, importer] = await Promise.all([
      store.getViewNode('views/logs'),
      store.getViewNode('services'),
    ]);
    const lease = granted(store.leaseView(importer));

    await files.write(LOGS, logs('TimeUnix'));
    const retired = {
      importer: importer.disposed,
      imported: view.disposed,
      builds: importer.parameterize(OTHER_SCOPE).relations.size,
      again: store.leaseView(importer),
      replaced: (await store.getViewNode('services')) !== importer,
    };
    lease[Symbol.dispose]();

    expect({ retired, released: { importer: importer.disposed, imported: view.disposed } }).toEqual(
      {
        retired: {
          importer: false,
          imported: false,
          builds: 1,
          again: 'retired',
          replaced: true,
        },
        released: { importer: true, imported: true },
      },
    );
    store.dispose();
  });

  it('keeps a view node that a leased view node imports by the index form of its ID', async () => {
    const base = '@frames/base/index.frame.json';
    const files = await createFrameFixture({
      [base]: logs('Timestamp'),
      [SERVICES]: { view: { imports: { 'base/index': { tables: ['logs'] } }, tables: {} } },
    });
    const store = files.store();
    const importer = await store.getViewNode('services');
    const imported = importer.imports.get('base/index')!;
    const lease = granted(store.leaseView(importer));

    await files.write(base, logs('TimeUnix'));
    const retired = {
      importer: importer.disposed,
      imported: imported.disposed,
      imports: store.leaseView(imported),
    };
    lease[Symbol.dispose]();

    expect({
      retired,
      released: { importer: importer.disposed, imported: imported.disposed },
    }).toEqual({
      retired: { importer: false, imported: false, imports: 'retired' },
      released: { importer: true, imported: true },
    });
    store.dispose();
  });

  it('resolves the view node of a host route again when an update disposed it before the store read it', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const getViewNode = FrameStore.prototype.getViewNode;
    const spy = vi
      .spyOn(FrameStore.prototype, 'getViewNode')
      .mockImplementationOnce(async function (this: FrameStore, frame: string) {
        const view = await getViewNode.call(this, frame);
        // The update disposes the view node before the caller reads it.
        await files.write(LOGS, logs('TimeUnix'));
        return view;
      });

    const overtaken = await store.resolveHostRoute(WORKFLOWS);
    spy.mockRestore();
    const kept = await store.resolveHostRoute(WORKFLOWS);

    expect({
      overtaken: {
        view: overtaken.invocation.parameterized.view?.disposed,
        held: store.holdsHostRoute(overtaken),
      },
      kept: {
        view: kept.invocation.parameterized.view?.disposed,
        held: store.holdsHostRoute(kept),
      },
    }).toEqual({
      overtaken: { view: false, held: false },
      kept: { view: false, held: true },
    });
    store.dispose();
  });

  it('disposes the workflow nodes of a file at the update that replaces it, unless a lease is open', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const first = await detector(store);
    await files.write(WORKFLOWS, workflows('Edited'));
    const second = await detector(store);
    const lease = granted(store.leaseWorkflow(WORKFLOWS, second));
    await files.write(WORKFLOWS, workflows('Edited again'));
    const leased = { second: second.disposed, lease: store.leaseWorkflow(WORKFLOWS, second) };
    lease[Symbol.dispose]();

    expect({
      first: first.disposed,
      replaced: store.leaseWorkflow(WORKFLOWS, first),
      leased,
      released: second.disposed,
    }).toEqual({
      first: true,
      replaced: 'retired',
      leased: { second: false, lease: 'retired' },
      released: true,
    });
    store.dispose();
  });

  it('disposes every resolved node with the store, whether or not a lease is open', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const [view, importer, workflow] = await Promise.all([
      store.getViewNode('views/logs'),
      store.getViewNode('services'),
      detector(store),
    ]);
    const lease = granted(store.leaseView(importer));
    store.dispose();
    lease[Symbol.dispose]();

    expect({
      view: view.disposed,
      importer: importer.disposed,
      workflow: workflow.disposed,
      host: view.host.disposed,
    }).toEqual({ view: true, importer: true, workflow: true, host: true });
    await expect(store.getViewNode('services')).rejects.toThrow(NodeHostDisposedError);
  });
});

describe('ViewLookupHost', () => {
  const engine = createMockDBEngine();

  it('owns its view instances and keeps their view nodes until it is disposed', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const view = await store.getViewNode('services');
    const host = new ViewLookupHost(store);
    const instance = await host.discover(engine, async () => view.unscopedInvocation());

    await files.write(LOGS, logs('TimeUnix'));
    const during = {
      owner: instance.host === host,
      view: view.disposed,
      lowers: instance.lowered.relations.size,
    };
    host[Symbol.dispose]();

    expect({ during, after: { instance: instance.disposed, view: view.disposed } }).toEqual({
      during: { owner: true, view: false, lowers: 1 },
      after: { instance: true, view: true },
    });
    await expect(host.discover(engine, async () => view.unscopedInvocation())).rejects.toThrow(
      NodeHostDisposedError,
    );
    store.dispose();
  });

  it('resolves again when an update retired the view node before the lease', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    using host = new ViewLookupHost(store);
    // Another holder keeps the retired view node undisposed, as a mounted frame does.
    const stale = await store.getViewNode('services');
    using _held = granted(store.leaseView(stale));
    const resolved: boolean[] = [];

    const instance = await host.discover(engine, async () => {
      const view = await store.getViewNode('services');
      if (resolved.length === 0) {
        await files.write(LOGS, logs('TimeUnix'));
      }
      resolved.push(view === stale);
      return view.unscopedInvocation();
    });

    expect({ resolved, stale: stale.disposed, reads: instance.view === stale }).toEqual({
      resolved: [true, false],
      stale: false,
      reads: false,
    });
    store.dispose();
  });

  it('rejects when the resolver returns a retired view node a second time', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    using host = new ViewLookupHost(store);
    const stale = await store.getViewNode('services');
    using _held = granted(store.leaseView(stale));
    await files.write(LOGS, logs('TimeUnix'));

    await expect(host.discover(engine, async () => stale.unscopedInvocation())).rejects.toThrow(
      LookupViewRetiredError,
    );
    store.dispose();
  });

  it('keeps no instance and no lease of a failed discovery', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    using host = new ViewLookupHost(store);
    const view = await store.getViewNode('services');
    const built: ViewInstanceNode[] = [];
    const failing = createMockDBEngine({
      discover: async (instance) => {
        built.push(instance);
        throw new Error('The catalog is unreachable.');
      },
    });

    const failed = await host
      .discover(failing, async () => view.unscopedInvocation())
      .then(
        () => 'discovered',
        (error: Error) => error.message,
      );
    // The host is live, so only a lease it kept would keep the retired view node undisposed.
    await files.write(LOGS, logs('TimeUnix'));

    expect({
      failed,
      instance: built.map((instance) => instance.disposed),
      view: view.disposed,
    }).toEqual({
      failed: 'The catalog is unreachable.',
      instance: [true],
      view: true,
    });
    store.dispose();
  });

  it('builds a variant of an instance under the lease of that instance', async () => {
    const files = await createFrameFixture(FILES);
    const store = files.store();
    const host = new ViewLookupHost(store);
    const view = await store.getViewNode('services');
    const instance = await host.discover(engine, async () => view.unscopedInvocation());
    await files.write(LOGS, logs('TimeUnix'));

    const variant = await host.discoverVariant(
      engine,
      instance,
      instance.invocation.withParameterized(view.parameterize(OTHER_SCOPE)),
    );
    const during = { view: view.disposed, lowers: variant.lowered.relations.size };
    host[Symbol.dispose]();

    expect({ during, after: { variant: variant.disposed, view: view.disposed } }).toEqual({
      during: { view: false, lowers: 1 },
      after: { variant: true, view: true },
    });
    await expect(host.discoverVariant(engine, instance, emptyViewInvocation())).rejects.toThrow(
      NodeHostDisposedError,
    );
    store.dispose();
  });
});
