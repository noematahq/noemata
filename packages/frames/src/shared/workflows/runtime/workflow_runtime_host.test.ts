import { describe, expect, test } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { createMockDBEngine } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { ALL_CATALOG_FILES } from '../../catalog/catalog_filter.ts';
import { STANDALONE_DOCUMENT } from '../../document/standalone_document.ts';
import type { FrameStore } from '../../store/frame_store.ts';
import type { StoreNodeHost } from '../../store/store_node_host.ts';
import { createFrameFixture } from '../../testing/frame_fixture.ts';
import type { ViewInstanceBody } from '../../view/model/view_instance_node.ts';
import { emptyViewInvocation } from '../../view/model/view_invocation_node.ts';
import { detectStepOf } from '../detection/workflow_detection_steps.ts';
import { workflowHashOf } from '../workflow_instance_hash.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { testWorkflowView } from '../../testing/workflow_view.ts';
import {
  WorkflowRuntimeHost,
  type WorkflowHostRoutes,
  type WorkflowInstanceLease,
} from './workflow_runtime_host.ts';
import {
  HostRouteViewRetiredError,
  WorkflowNodeRetiredError,
} from './workflow_runtime_host_errors.ts';

const PATH = '@frames/svc/detectors.workflows.json';
const BASE = '@frames/base/index.frame.json';
const SVC = '@frames/svc/index.frame.json';

const threshold = (value: string) => ({
  title: 'Errors',
  enabled: true,
  schedule: { every: '1m' },
  execute: { threshold: { from: 'events', value } },
});
const workflows = (entries: Record<string, ReturnType<typeof threshold>>) =>
  JSON.stringify({ workflows: entries });
const base = (timestamp: string) =>
  JSON.stringify({ view: { tables: { events: { table: { from: 'events', timestamp } } } } });
const importer = JSON.stringify({
  view: { imports: { base: { tables: ['events'] } }, tables: {} },
});

/** Lets the store apply a written file and notify its subscribers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** The entry of the workflow `name` in the workflows file at `path`, as the store lists it now. */
async function entryOf(store: FrameStore, name: string, path = PATH) {
  const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
  return entries.find((entry) => entry.ref === `${path}#${name}`)!;
}

/** Whether a read that builds the workflow hash of `instance` throws for a disposed instance. */
function readsAfterDisposal(instance: WorkflowInstanceNode): boolean {
  try {
    workflowHashOf(instance);
    return false;
  } catch (error) {
    return NodeHostDisposedError.is(error);
  }
}

/** `leased` for a granted lease, which it releases, and otherwise the name of the error. */
async function leaseOutcome(
  lease: () => WorkflowInstanceLease | Promise<WorkflowInstanceLease>,
): Promise<string> {
  try {
    (await lease())[Symbol.dispose]();
    return 'leased';
  } catch (error) {
    return (error as Error).name;
  }
}

/**
 * Host routes over one host frame `svc` whose host route each
 * `resolveHostRoute` call resolves when the test settles it, with the calls
 * the host made.
 */
function stubRoutes(overrides: Partial<WorkflowHostRoutes> = {}) {
  const builds: PromiseWithResolvers<ViewInstanceBody>[] = [];
  const hosts = new Set<StoreNodeHost>();
  const calls: string[] = [];
  const counted = <A extends unknown[], R>(name: string, call: (...args: A) => R) => {
    return (...args: A): R => {
      calls.push(name);
      return call(...args);
    };
  };
  const routes: WorkflowHostRoutes = {
    workflowHostFrameId: counted('workflowHostFrameId', () => 'svc'),
    resolveHostRoute: counted('resolveHostRoute', () => {
      const build = Promise.withResolvers<ViewInstanceBody>();
      builds.push(build);
      return build.promise;
    }),
    holdsHostRoute: counted('holdsHostRoute', overrides.holdsHostRoute ?? (() => true)),
    leaseView: counted('leaseView', overrides.leaseView ?? (() => 'unheld')),
    leaseWorkflow: counted('leaseWorkflow', overrides.leaseWorkflow ?? (() => 'unheld')),
    attachNodeHost: (attached) => {
      hosts.add(attached);
      return () => hosts.delete(attached);
    },
  };
  return {
    routes,
    builds,
    calls,
    /** Notifies the host of an update of the routes. */
    update: () => hosts.forEach((attached) => attached.storeUpdated()),
  };
}

const CODE_BUILT = WorkflowNode.of(
  { enabled: true, title: 'Built', schedule: false, execute: { steps: [{ '@expr/literal': 1 }] } },
  { ref: '@frames/built.workflows.json#built', contextDocuments: [] },
  TEST_NODE_HOST,
);

describe('WorkflowRuntimeHost', () => {
  test('keeps one instance per workflow until an update removes or replaces the workflow or its host route', async () => {
    const files = await createFrameFixture({
      [BASE]: base('Timestamp'),
      [SVC]: importer,
      [PATH]: workflows({ errors: threshold('count()'), warnings: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    /** The instance that an occurrence of the workflow `name` reads, with its detect step built. */
    const occurrence = async (name: string) => {
      const entry = await entryOf(store, name);
      using lease = await host.lease(entry.resolved, entry.path);
      detectStepOf(lease.instance, store.dialect.query);
      return { instance: lease.instance, resolved: entry.resolved };
    };

    const first = await occurrence('errors');
    const second = await occurrence('errors');
    const warnings = await occurrence('warnings');
    const unchanged = {
      instance: second.instance === first.instance,
      view: warnings.instance.view === first.instance.view,
      host: first.instance.host === host && first.instance.view.host === host,
      frame: first.instance.view.route?.fileFrame.frameDocumentId,
    };

    // The update disposes the replaced and the removed workflow without a later read.
    await files.write(PATH, workflows({ errors: threshold('countIf(1)') }));
    await flush();
    const atRevision = {
      replaced: first.instance.disposed,
      removed: warnings.instance.disposed,
      view: first.instance.view.disposed,
    };
    const revised = await occurrence('errors');

    // A change in a view the host frame imports disposes the view instance and its workflow instances.
    await files.write(BASE, base('TimeUnix'));
    await flush();
    const atImport = { instance: revised.instance.disposed, view: revised.instance.view.disposed };
    const imported = await occurrence('errors');

    expect({
      unchanged,
      atRevision,
      revised: {
        instance: revised.instance === first.instance,
        view: revised.instance.view === first.instance.view,
      },
      atImport,
      imported: {
        resolved: imported.resolved === revised.resolved,
        instance: imported.instance === revised.instance,
        view: imported.instance.view === revised.instance.view,
      },
    }).toEqual({
      unchanged: { instance: true, view: true, host: true, frame: 'svc' },
      atRevision: { replaced: true, removed: true, view: false },
      revised: { instance: false, view: true },
      atImport: { instance: true, view: true },
      imported: { resolved: true, instance: false, view: false },
    });
    store.dispose();
  });

  test('a run that holds a lease finishes on the instance it started with', async () => {
    const files = await createFrameFixture({
      [BASE]: base('Timestamp'),
      [SVC]: importer,
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { resolved } = await entryOf(store, 'errors');
    const running = await host.lease(resolved, PATH);

    await files.write(BASE, base('TimeUnix'));
    await flush();
    // The update retired both entries and the store entry of the view node.
    // The run still builds and reads the values of its instance.
    const viewNode = running.instance.view.view;
    const retired = {
      instance: running.instance.disposed,
      view: running.instance.view.disposed,
      viewNode: viewNode.disposed,
      replacedViewNode: (await store.getViewNode('svc')) !== viewNode,
      detects: detectStepOf(running.instance, store.dialect.query) !== null,
      hashes: typeof workflowHashOf(running.instance),
    };
    using next = await host.lease(resolved, PATH);
    const replaced = {
      instance: next.instance === running.instance,
      view: next.instance.view === running.instance.view,
    };
    // A lease reads no instance from a disposed entry, so the test keeps the instance.
    const { instance } = running;
    running[Symbol.dispose]();

    expect({
      retired,
      replaced,
      released: {
        instance: instance.disposed,
        view: instance.view.disposed,
        viewNode: viewNode.disposed,
        throws: readsAfterDisposal(instance),
      },
      next: { instance: next.instance.disposed, view: next.instance.view.disposed },
    }).toEqual({
      retired: {
        instance: false,
        view: false,
        viewNode: false,
        replacedViewNode: true,
        detects: true,
        hashes: 'string',
      },
      replaced: { instance: false, view: false },
      released: { instance: true, view: true, viewNode: true, throws: true },
      next: { instance: false, view: false },
    });
    store.dispose();
  });

  test('replaces the instance of a ref that is leased with another resolved workflow', async () => {
    const files = await createFrameFixture({
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { resolved } = await entryOf(store, 'errors');
    const rebuilt = new WorkflowNode(
      resolved.definition,
      resolved.source,
      {
        ref: resolved.ref,
        contextDocuments: resolved.contextDocuments,
        connectors: resolved.connectors,
      },
      TEST_NODE_HOST,
    );
    using first = await host.lease(resolved, PATH);
    using other = await host.lease(rebuilt, PATH);
    using again = await host.lease(rebuilt, PATH);

    expect({
      other: other.instance === first.instance,
      again: again.instance === other.instance,
      workflow: other.instance.workflow === rebuilt,
    }).toEqual({ other: false, again: true, workflow: true });
    store.dispose();
  });

  test('keeps the instance in service when a lease of a workflow node that the store retired fails', async () => {
    const files = await createFrameFixture({
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const stale = (await entryOf(store, 'errors')).resolved;
    await files.write(PATH, workflows({ errors: threshold('countIf(1)') }));
    await flush();
    const current = (await entryOf(store, 'errors')).resolved;
    using running = await host.lease(current, PATH);

    const refused = await leaseOutcome(() => host.lease(stale, PATH));
    using again = await host.lease(current, PATH);

    expect({
      refused,
      retired: running.retired,
      kept: again.instance === running.instance,
    }).toEqual({ refused: WorkflowNodeRetiredError.name, retired: false, kept: true });
    store.dispose();
  });

  test('owns a workflow it builds for one run, and refuses a workflow node that the store retired', async () => {
    const files = await createFrameFixture({
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { resolved } = await entryOf(store, 'errors');
    const built = host.leaseBuilt(CODE_BUILT.definition, {
      ref: CODE_BUILT.ref,
      contextDocuments: [],
    });
    const { workflow } = built.instance;
    const owned = { host: workflow.host === host, disposed: workflow.disposed };
    built[Symbol.dispose]();

    // A run holds the listed workflow while an update replaces its file.
    const running = await host.lease(resolved, PATH);
    await files.write(PATH, workflows({ errors: threshold('countIf(1)') }));
    await flush();
    // The retired workflow node is undisposed while the run holds it, and no new instance is built on it.
    const held = {
      disposed: resolved.disposed,
      lease: await leaseOutcome(() => host.lease(resolved, PATH)),
      unhosted: await leaseOutcome(() => host.leaseUnhosted(resolved)),
    };
    running[Symbol.dispose]();
    const current = await entryOf(store, 'errors');

    expect({
      owned,
      released: { instance: built.instance.disposed, workflow: workflow.disposed },
      held,
      stale: resolved.disposed,
      refused: await leaseOutcome(() => host.lease(resolved, PATH)),
      listedAgain: {
        replaced: current.resolved !== resolved,
        lease: await leaseOutcome(() => host.lease(current.resolved, PATH)),
      },
    }).toEqual({
      owned: { host: true, disposed: false },
      released: { instance: true, workflow: true },
      held: {
        disposed: false,
        lease: WorkflowNodeRetiredError.name,
        unhosted: WorkflowNodeRetiredError.name,
      },
      stale: true,
      refused: WorkflowNodeRetiredError.name,
      listedAgain: { replaced: true, lease: 'leased' },
    });
    store.dispose();
  });

  test('runs the workflows without a host frame on instances of the empty view', async () => {
    const LOOSE = '@frames/loose/one.workflows.json';
    const OTHER = '@frames/other/two.workflows.json';
    const files = await createFrameFixture({
      [LOOSE]: workflows({ errors: threshold('count()') }),
      [OTHER]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    using loose = await host.lease((await entryOf(store, 'errors', LOOSE)).resolved, LOOSE);
    using other = await host.lease((await entryOf(store, 'errors', OTHER)).resolved, OTHER);
    const built = host.leaseUnhosted(CODE_BUILT);
    const builtAgain = host.leaseUnhosted(CODE_BUILT);
    const view = loose.instance.view;
    built[Symbol.dispose]();

    expect({
      shared: other.instance.view === view,
      route: view.route,
      relations: view.parameterized.relations.size,
      instanceRoute: loose.instance.route,
      standalone: loose.instance.document === STANDALONE_DOCUMENT,
      built: {
        route: built.instance.view.route,
        relations: built.instance.view.parameterized.relations.size,
        view: builtAgain.instance.view === built.instance.view,
        kept: builtAgain.instance === built.instance,
        disposed: [built.instance.disposed, builtAgain.instance.disposed],
      },
    }).toEqual({
      shared: true,
      route: null,
      relations: 0,
      instanceRoute: null,
      standalone: true,
      built: { route: null, relations: 0, view: true, kept: false, disposed: [true, false] },
    });
    builtAgain[Symbol.dispose]();
    store.dispose();
  });

  test('runs the workflows files that one frame hosts on one view instance', async () => {
    const LATENCY = '@frames/svc/checks/latency.workflows.json';
    const files = await createFrameFixture({
      [BASE]: base('Timestamp'),
      [SVC]: importer,
      [PATH]: workflows({ errors: threshold('count()') }),
      [LATENCY]: workflows({ slow: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    using errors = await host.lease((await entryOf(store, 'errors')).resolved, PATH);
    using slow = await host.lease((await entryOf(store, 'slow', LATENCY)).resolved, LATENCY);

    expect({
      shared: errors.instance.view === slow.instance.view,
      frame: errors.instance.view.route?.fileFrame.frameDocumentId,
    }).toEqual({ shared: true, frame: 'svc' });
    store.dispose();
  });

  test.each([
    ['base/sub', '@frames/base/sub.frame.json'],
    ['base/{ServiceName}', '@frames/base/{ServiceName}.frame.json'],
  ])('a lease reads the view of the host frame created at %s', async (_, created) => {
    const NESTED = '@frames/base/sub/check.workflows.json';
    const view = (from: string) =>
      JSON.stringify({ view: { tables: { events: { table: { from, timestamp: 'Timestamp' } } } } });
    const files = await createFrameFixture({
      [BASE]: view('old_logs'),
      [NESTED]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const hosted = async () => {
      using lease = await host.lease((await entryOf(store, 'errors', NESTED)).resolved, NESTED);
      const { view: instance } = lease.instance;
      return {
        frame: instance.route?.fileFrame.frameDocumentId,
        table: instance.parameterized.relations.get('events')!.table,
        instance,
      };
    };
    const before = await hosted();
    await files.write(created, view('new_logs'));
    await flush();
    const after = await hosted();

    expect({
      before: { frame: before.frame, table: before.table, disposed: before.instance.disposed },
      after: after.table,
    }).toEqual({
      before: { frame: 'base', table: 'old_logs', disposed: true },
      after: 'new_logs',
    });
    store.dispose();
  });

  test('disposes its instances with open leases and refuses a later lease', async () => {
    const files = await createFrameFixture({
      [BASE]: base('Timestamp'),
      [SVC]: importer,
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    const host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const { resolved } = await entryOf(store, 'errors');
    const open = await host.lease(resolved, PATH);
    // A lease reads no instance from a disposed entry, so the test keeps the instance.
    const { instance } = open;
    const unhosted = host.leaseUnhosted(CODE_BUILT);
    host[Symbol.dispose]();
    // The disposed host follows no update.
    await files.write(BASE, base('TimeUnix'));
    await flush();
    open[Symbol.dispose]();

    expect({
      instance: instance.disposed,
      view: instance.view.disposed,
      emptyView: unhosted.instance.view.disposed,
      viewFacts: (() => {
        try {
          instance.view.engineFacts({}, () => ({ markInterned: () => undefined }));
          return 'read';
        } catch (error) {
          return (error as Error).message;
        }
      })(),
      leased: (() => {
        try {
          return open.instance.disposed;
        } catch (error) {
          return (error as Error).name;
        }
      })(),
      lease: await leaseOutcome(() => host.lease(resolved, PATH)),
      unhosted: await leaseOutcome(() => host.leaseUnhosted(CODE_BUILT)),
    }).toEqual({
      instance: true,
      view: true,
      emptyView: true,
      viewFacts: 'A view instance was used after its disposal.',
      leased: NodeHostDisposedError.name,
      lease: NodeHostDisposedError.name,
      unhosted: NodeHostDisposedError.name,
    });
    store.dispose();
  });

  test('retains no instance through a lease that is kept after the disposal of the host', async () => {
    const files = await createFrameFixture({
      [PATH]: workflows({ errors: threshold('count()') }),
    });
    const store = files.store({ schemaValidation: false });
    const host = new WorkflowRuntimeHost(createMockDBEngine(), store);
    const leased = async (): Promise<{
      lease: WorkflowInstanceLease;
      instance: WeakRef<WorkflowInstanceNode>;
    }> => {
      const lease = await host.lease((await entryOf(store, 'errors')).resolved, PATH);
      return { lease, instance: new WeakRef(lease.instance) };
    };
    const { lease, instance } = await leased();

    host[Symbol.dispose]();
    await collectGarbage();

    expect({ collected: instance.deref() === undefined, retired: lease.retired }).toEqual({
      collected: true,
      retired: true,
    });
    lease[Symbol.dispose]();
    store.dispose();
  });

  test('builds a view instance again after a failed build and after a build that an update overtook', async () => {
    const body: ViewInstanceBody = { invocation: emptyViewInvocation(), route: null };
    const overtaken: ViewInstanceBody = { invocation: emptyViewInvocation(), route: null };
    const { routes, builds } = stubRoutes({ holdsHostRoute: (route) => route !== overtaken });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), routes);

    const failing = leaseOutcome(() => host.lease(CODE_BUILT, PATH));
    builds[0]!.reject(new Error('invalid view'));
    const failed = await failing;

    const leasing = host.lease(CODE_BUILT, PATH);
    builds[1]!.resolve(overtaken);
    await flush();
    builds[2]!.resolve(body);
    using lease = await leasing;

    expect({
      failed,
      builds: builds.length,
      view: { disposed: lease.instance.view.disposed, host: lease.instance.view.host === host },
    }).toEqual({ failed: 'Error', builds: 3, view: { disposed: false, host: true } });
  });

  test('builds no view instance on a view node that an update retired during the build', async () => {
    const view = (await testWorkflowView('svc', { [SVC]: { view: { tables: {} } } })).invocation;
    const retired: ViewInstanceBody = { invocation: view, route: null };
    const current: ViewInstanceBody = { invocation: view, route: null };
    const answers: ('retired' | 'unheld')[] = ['retired', 'unheld'];
    const { routes, builds, calls } = stubRoutes({
      leaseView: () => answers.shift()!,
      // The update that retired the view node dropped the host route that read it.
      holdsHostRoute: (route) => route !== retired,
    });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), routes);

    const leasing = host.lease(CODE_BUILT, PATH);
    builds[0]!.resolve(retired);
    await flush();
    const afterRetired = { builds: builds.length, leaseWorkflow: calls.includes('leaseWorkflow') };
    builds[1]!.resolve(current);
    using lease = await leasing;

    expect({ afterRetired, builds: builds.length, view: lease.instance.view.disposed }).toEqual({
      afterRetired: { builds: 2, leaseWorkflow: false },
      builds: 2,
      view: false,
    });
  });

  test('rejects a lease when the routes hold a host route whose view node they retired', async () => {
    const view = (await testWorkflowView('svc', { [SVC]: { view: { tables: {} } } })).invocation;
    const { routes, builds } = stubRoutes({ leaseView: () => 'retired' });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), routes);

    const leasing = leaseOutcome(() => host.lease(CODE_BUILT, PATH));
    builds[0]!.resolve({ invocation: view, route: null });

    // The host resolves the host route once: a further resolve would return the same route.
    expect({ outcome: await leasing, builds: builds.length }).toEqual({
      outcome: HostRouteViewRetiredError.name,
      builds: 1,
    });
  });

  test('keeps a view build in flight through an update that leaves its host route in service', async () => {
    const body: ViewInstanceBody = { invocation: emptyViewInvocation(), route: null };
    const { routes, builds, update } = stubRoutes();
    using host = new WorkflowRuntimeHost(createMockDBEngine(), routes);

    const leasing = host.lease(CODE_BUILT, PATH);
    update();
    builds[0]!.resolve(body);
    using lease = await leasing;

    expect({ builds: builds.length, view: lease.instance.view.disposed }).toEqual({
      builds: 1,
      view: false,
    });
  });

  test('leases an instance in service without route work, and reads one fact per entry at an update', async () => {
    const body: ViewInstanceBody = { invocation: emptyViewInvocation(), route: null };
    const { routes, builds, calls, update } = stubRoutes({
      // A lease that the routes granted on an entry that stays in service.
      leaseWorkflow: () => ({ retired: false, [Symbol.dispose]: () => {} }),
    });
    using host = new WorkflowRuntimeHost(createMockDBEngine(), routes);
    const building = host.lease(CODE_BUILT, PATH);
    builds[0]!.resolve(body);
    using first = await building;
    const built = calls.splice(0);

    const again = host.lease(CODE_BUILT, PATH);
    const synchronous = !(again instanceof Promise);
    using second = await again;
    const leased = calls.splice(0);
    update();
    using third = await host.lease(CODE_BUILT, PATH);

    expect({
      built,
      synchronous,
      leased,
      atUpdate: calls,
      kept: second.instance === first.instance && third.instance === first.instance,
    }).toEqual({
      // The empty view has no view node, so the host asks for no view lease.
      built: ['workflowHostFrameId', 'resolveHostRoute', 'holdsHostRoute', 'leaseWorkflow'],
      synchronous: true,
      leased: [],
      atUpdate: ['holdsHostRoute'],
      kept: true,
    });
  });
});
