import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostEntry, type NodeHostLease } from '@noemata/std/node_host_entry.ts';
import type { DBEngine } from '../../db/db_engine.ts';
import type { ResolvedNodeLease } from '../../store/resolved_node_host.ts';
import type { StoreNodeHost } from '../../store/store_node_host.ts';
import {
  emptyViewInstance,
  ViewInstanceNode,
  type ViewInstanceBody,
} from '../../view/model/view_instance_node.ts';
import type { ViewNode } from '../../view/model/view_node.ts';
import { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import { WorkflowNode, type WorkflowNodeFiles } from '../workflow_node.ts';
import {
  HostRouteViewRetiredError,
  WorkflowNodeRetiredError,
} from './workflow_runtime_host_errors.ts';

/**
 * What a {@link WorkflowRuntimeHost} reads the host frames of its workflows
 * from, and what tells it that an entry is stale. A `FrameStore` implements
 * it.
 */
export interface WorkflowHostRoutes {
  /**
   * The ID of the frame that hosts the workflows file at `path`, or `null`
   * when no frame is at or above the file. Throws for a file that no host
   * route can run.
   */
  workflowHostFrameId(path: string): string | null;
  /**
   * What the view instance of the frame that hosts the file at `path` is
   * built from, with no host route when no frame hosts the file.
   */
  resolveHostRoute(path: string): Promise<ViewInstanceBody>;
  /**
   * Whether `route` is what {@link resolveHostRoute} returns for its host
   * frame now. `false` after the update that changed a file the host route
   * depends on (`FrameStore.holdsHostRoute`).
   */
  holdsHostRoute(route: ViewInstanceBody): boolean;
  /** Opens a lease that keeps `view` undisposed (`FrameStore.leaseView`). */
  leaseView(view: ViewNode): ResolvedNodeLease;
  /** Opens a lease that keeps `workflow` undisposed (`FrameStore.leaseWorkflow`). */
  leaseWorkflow(path: string, workflow: WorkflowNode): ResolvedNodeLease;
  /**
   * Attaches `host` until the returned function is called: the routes call
   * `host.storeUpdated()` after each update of the files, and read the
   * host's entries when they mark the interned nodes of their store
   * (`FrameStore.attachNodeHost`).
   */
  attachNodeHost(host: StoreNodeHost): () => void;
}

/**
 * A workflow instance that its holder keeps in service. The holder reads
 * {@link instance} until it disposes the lease: one lease per run, held from
 * the read of the instance until the run has ended. `retired` is `true` once
 * the host retired the instance, and a run that has not started then takes a
 * new lease.
 */
export interface WorkflowInstanceLease extends NodeHostLease {
  /**
   * The instance. The lease of an instance that the host keeps reads it from
   * the host's cache entry, so a lease that its holder keeps after the
   * disposal of the entry retains no instance, and the read then throws
   * `NodeHostDisposedError`.
   */
  readonly instance: WorkflowInstanceNode;
}

/**
 * The value of a view entry: a view instance, and the lease that the entry
 * holds on the store entry of the view node the instance was built from. The
 * view node of a retired store entry therefore stays undisposed until the
 * view instance is disposed.
 */
class HostedView implements Disposable {
  readonly instance: ViewInstanceNode;
  /** Called at the disposal; `null` unless the host retired the entry while a lease was open. */
  disposed: (() => void) | null = null;
  /**
   * `'unheld'` for the instance of the empty view, which has no view node,
   * and for a view node that the routes hold no entry for, such as the view
   * of a detection scenario.
   */
  readonly #resolved: NodeHostLease | 'unheld';

  constructor(instance: ViewInstanceNode, resolved: NodeHostLease | 'unheld') {
    this.instance = instance;
    this.#resolved = resolved;
  }

  [Symbol.dispose](): void {
    this.disposed?.();
    this.instance[Symbol.dispose]();
    if (this.#resolved !== 'unheld') {
      this.#resolved[Symbol.dispose]();
    }
  }
}

/** The view instance of a host frame while the host builds it and once it is built. */
interface HostViewRecord {
  /**
   * The build, which concurrent reads share. It resolves to `null` when an
   * update overtook the build or the host was disposed during it. The record
   * has left the cache by then.
   */
  readonly building: Promise<NodeHostEntry<HostedView> | null>;
  /** The built entry with the host route it was built from, or `null` while the build runs. */
  built: { readonly entry: NodeHostEntry<HostedView>; readonly route: ViewInstanceBody } | null;
}

/**
 * The value of a workflow entry: the instance, the entry of its view instance
 * with the lease the instance holds on it, and the lease on the store entry
 * of its workflow node. The view instance and the workflow node of a retired
 * entry therefore stay undisposed until the workflow instance is disposed.
 */
class HostedWorkflow implements Disposable {
  readonly instance: WorkflowInstanceNode;
  /** Called at the disposal; `null` unless the host retired the entry while a lease was open. */
  disposed: (() => void) | null = null;
  readonly view: NodeHostEntry<HostedView>;
  readonly #viewLease: NodeHostLease;
  /**
   * `'unheld'` for a workflow node that the routes hold no entry for: one
   * that code built, and one of a workflows file with a failed read.
   */
  readonly #resolved: NodeHostLease | 'unheld';

  constructor(
    workflow: WorkflowNode,
    view: NodeHostEntry<HostedView>,
    resolved: NodeHostLease | 'unheld',
    host: NodeHost,
  ) {
    this.instance = new WorkflowInstanceNode(workflow, view.value.instance, host);
    this.view = view;
    this.#viewLease = view.lease();
    this.#resolved = resolved;
  }

  /**
   * Whether an update of the routes made the instance stale: the host
   * retired its view instance, or the routes retired the entry of its
   * workflow node. An instance of a workflow node that the routes hold no
   * entry for is stale after every update, because no entry reports whether
   * the update replaced the node.
   */
  get stale(): boolean {
    return this.#viewLease.retired || this.#resolved === 'unheld' || this.#resolved.retired;
  }

  [Symbol.dispose](): void {
    this.disposed?.();
    this.instance[Symbol.dispose]();
    this.#viewLease[Symbol.dispose]();
    if (this.#resolved !== 'unheld') {
      this.#resolved[Symbol.dispose]();
    }
  }
}

/**
 * The lease of an instance that the host keeps: a lease on the entry of the
 * workflow. It reads the instance from the entry, which drops its value when
 * it is disposed.
 */
class KeptInstanceLease implements WorkflowInstanceLease {
  readonly #entry: NodeHostEntry<HostedWorkflow>;
  readonly #lease: NodeHostLease;

  constructor(entry: NodeHostEntry<HostedWorkflow>) {
    this.#entry = entry;
    this.#lease = entry.lease();
  }

  /** @throws {NodeHostDisposedError} when the entry is disposed. */
  get instance(): WorkflowInstanceNode {
    return this.#entry.value.instance;
  }

  get retired(): boolean {
    return this.#lease.retired;
  }

  [Symbol.dispose](): void {
    this.#lease[Symbol.dispose]();
  }
}

/**
 * The lease of an instance that the host built for one run and does not
 * keep. Disposing the lease disposes the instance and then `owned`.
 */
class UnkeptInstanceLease implements WorkflowInstanceLease {
  readonly instance: WorkflowInstanceNode;
  readonly retired = false;
  readonly #owned: Disposable | null;
  readonly #released: (instance: WorkflowInstanceNode) => void;

  /** `released` receives the instance when the lease is disposed, before the instance is. */
  constructor(
    instance: WorkflowInstanceNode,
    owned: Disposable | null,
    released: (instance: WorkflowInstanceNode) => void,
  ) {
    this.instance = instance;
    this.#owned = owned;
    this.#released = released;
  }

  [Symbol.dispose](): void {
    this.#released(this.instance);
    this.instance[Symbol.dispose]();
    this.#owned?.[Symbol.dispose]();
  }
}

/**
 * The node host of the workflows that one process part runs: the scheduler
 * and executor pool of a server, a CLI command, or a detection scenario. It
 * holds the engine its runs execute on, and it owns the view instance of each
 * host frame, the workflow instance of each workflow, and one instance of the
 * empty view for the runs whose instance it does not keep.
 *
 * A run reads its instance through a lease ({@link lease}). The host retires
 * an entry at the update of its {@link WorkflowHostRoutes} that makes the
 * entry stale, and removes it from its cache, so the next lease builds a new
 * instance. The instance of a retired entry is disposed when its last lease
 * is released, so a run finishes on the nodes it started with. Each entry
 * holds a lease on the store entry of the view node or the workflow node that
 * its instance was built from, so the store disposes neither while the
 * instance is in use. An entry holds no lease only for a node that the routes
 * hold no entry for (`'unheld'`).
 */
export class WorkflowRuntimeHost extends NodeHost implements StoreNodeHost {
  /** The engine that the runs of this host execute their queries on. */
  readonly engine: DBEngine;
  readonly #routes: WorkflowHostRoutes;
  readonly #detach: () => void;
  /**
   * The instance of the empty view that {@link leaseUnhosted} and
   * {@link leaseBuilt} build their instances on. The host builds it at the
   * first such lease and never retires it. `null` before that lease and
   * after the disposal of the host.
   */
  #emptyView: NodeHostEntry<HostedView> | null = null;
  /**
   * The view instance of each host frame. This is a cache. Its key is the ID
   * of the host frame, and `null` for the workflows files without a host
   * frame, which share one instance of the empty view. It has no count
   * bound: it holds one entry per frame that hosts a workflows file the host
   * leased a workflow of. An entry is retired at the update after which the
   * routes no longer hold the host route it was built from, and disposed
   * with the host. A build that an update overtook is not kept.
   */
  readonly #views = new Map<string | null, HostViewRecord>();
  /**
   * The instance of each workflow. This is a cache. Its key is the workflow
   * ref, and it has no count bound: it holds one entry per workflow the host
   * leased. An entry is retired at the update that makes it stale
   * (`HostedWorkflow.stale`), and at a lease of its ref with another
   * resolved workflow. It is disposed with the host.
   */
  readonly #workflows = new Map<string, NodeHostEntry<HostedWorkflow>>();
  /**
   * The retired entries on which a lease was open when the host retired
   * them. A run still reads their instances, so {@link markEntries} passes
   * them. Its bound is the open leases on retired entries. An entry leaves
   * when its value is disposed, which is when its last lease is released,
   * and all leave at the disposal of the host.
   */
  readonly #retiredLeased = new Set<NodeHostEntry<HostedView | HostedWorkflow>>();
  /** The instances of {@link leaseUnhosted} and {@link leaseBuilt} whose lease is open. */
  readonly #unkeptInstances = new Set<WorkflowInstanceNode>();
  /**
   * Whether an owner left the host since the latest {@link storeUpdated}: the
   * host disposed an entry or an unkept instance, or a hosted node dropped a
   * kept value.
   */
  #retirements = false;
  /** Removes an unkept instance from {@link #unkeptInstances} when its lease is disposed. */
  readonly #unkeptReleased = (instance: WorkflowInstanceNode): void => {
    this.#unkeptInstances.delete(instance);
    this.#retirements = true;
  };

  constructor(engine: DBEngine, routes: WorkflowHostRoutes) {
    super();
    this.engine = engine;
    this.#routes = routes;
    this.owning();
    this.#detach = routes.attachNodeHost(this);
  }

  /** See `NodeHost.keptValueDropped`: {@link storeUpdated} reports the drop at the next update. */
  override keptValueDropped(): void {
    this.#retirements = true;
  }

  /** See `StoreNodeHost.storeUpdated`. */
  storeUpdated(): boolean {
    this.#retireStale();
    const retirements = this.#retirements;
    this.#retirements = false;
    return retirements;
  }

  /**
   * See `StoreNodeHost.markEntries`. A view instance whose build is in
   * flight is in no entry yet, and the build stores it after the mark.
   */
  markEntries(mark: InternedMark): void {
    if (this.#emptyView !== null) {
      mark.node(this.#emptyView.value.instance);
    }
    for (const { built } of this.#views.values()) {
      if (built !== null) {
        mark.node(built.entry.value.instance);
      }
    }
    for (const entry of this.#workflows.values()) {
      mark.node(entry.value.instance);
    }
    for (const entry of this.#retiredLeased) {
      if (!entry.disposed) {
        mark.node(entry.value.instance);
      }
    }
    for (const instance of this.#unkeptInstances) {
      mark.node(instance);
    }
  }

  /** Retires `entry`, and keeps it for {@link markEntries} while a lease is open on it. */
  #retire(entry: NodeHostEntry<HostedView | HostedWorkflow>): void {
    entry.retire();
    if (entry.disposed) {
      this.#retirements = true;
    } else {
      this.#retiredLeased.add(entry);
      const released = () => {
        this.#retiredLeased.delete(entry);
        this.#retirements = true;
      };
      entry.value.disposed = released;
    }
  }

  /**
   * Leases the instance of `workflow` on the frame that hosts the workflows
   * file at `path`, or on an instance of the empty view when no frame hosts
   * the file. The host builds the view instance and the workflow instance on
   * the first lease and keeps them for the later ones. A lease of an instance
   * in service reads the entry of the workflow, counts the lease, and returns
   * without a promise.
   * @throws {NodeHostDisposedError} when the host is disposed.
   * @throws {WorkflowNodeRetiredError} when a store update retired `workflow`
   *   after the caller listed it.
   * @throws {HostRouteViewRetiredError} when the routes hold a host route
   *   whose view node they retired.
   * @throws what the routes throw for a file that no host route can run, or
   *   whose host route does not resolve.
   */
  lease(
    workflow: WorkflowNode,
    path: string,
  ): WorkflowInstanceLease | Promise<WorkflowInstanceLease> {
    this.assertLive();
    // An entry in the cache is in service: the update that makes an entry stale removes it.
    const kept = this.#workflows.get(workflow.ref);
    return kept !== undefined && kept.value.instance.workflow === workflow
      ? new KeptInstanceLease(kept)
      : this.#build(workflow, path);
  }

  /** Leases the instance of `workflow` once the view instance of the frame that hosts `path` is built. */
  async #build(workflow: WorkflowNode, path: string): Promise<WorkflowInstanceLease> {
    for (;;) {
      this.assertLive();
      const view = await this.#viewEntry(path);
      // An update overtook the build or retired the entry after it, so each
      // further pass follows an update of the routes.
      if (view !== null && !view.retired) {
        return this.#leaseOn(workflow, path, view);
      }
    }
  }

  /**
   * Leases a new instance of `workflow` on the instance of the empty view,
   * for a run without a host frame, such as a connector test. The host does
   * not keep the instance: disposing the lease disposes it and releases the
   * lease on the store entry of `workflow`.
   * @throws {NodeHostDisposedError} when the host is disposed.
   * @throws {WorkflowNodeRetiredError} when a store update retired `workflow`
   *   after the caller listed it.
   */
  leaseUnhosted(workflow: WorkflowNode): WorkflowInstanceLease {
    this.assertLive();
    const resolved = this.#resolvedLease(workflow, workflow.path);
    return this.#unkept(workflow, resolved === 'unheld' ? null : resolved);
  }

  /**
   * Leases a new instance of the workflow that the host builds from
   * `definition` for one run, such as an alert retirement, on the instance of
   * the empty view. The host owns the workflow node and the instance and
   * keeps neither: disposing the lease disposes both.
   * @throws {NodeHostDisposedError} when the host is disposed.
   * @throws {TypeError} when `definition` pins a connector (`WorkflowNode.of`).
   */
  leaseBuilt(
    definition: WorkflowDefinition,
    files: Omit<WorkflowNodeFiles, 'connectors'>,
  ): WorkflowInstanceLease {
    this.assertLive();
    const workflow = WorkflowNode.of(definition, files, this);
    return this.#unkept(workflow, workflow);
  }

  /**
   * The lease of a new instance of `workflow` on the instance of the empty
   * view, whose release disposes the instance and then `owned`.
   */
  #unkept(workflow: WorkflowNode, owned: Disposable | null): WorkflowInstanceLease {
    this.#emptyView ??= new NodeHostEntry(new HostedView(emptyViewInstance(this), 'unheld'));
    const instance = new WorkflowInstanceNode(workflow, this.#emptyView.value.instance, this);
    this.#unkeptInstances.add(instance);
    return new UnkeptInstanceLease(instance, owned, this.#unkeptReleased);
  }

  /**
   * The lease on the store entry of `workflow`, or `'unheld'` for a workflow
   * node that the routes hold no entry for.
   * @throws {WorkflowNodeRetiredError} when the routes retired the entry.
   */
  #resolvedLease(workflow: WorkflowNode, path: string): NodeHostLease | 'unheld' {
    const resolved = this.#routes.leaseWorkflow(path, workflow);
    if (resolved === 'retired') {
      throw new WorkflowNodeRetiredError(workflow.ref);
    }
    return resolved;
  }

  /**
   * The entry of the view instance of the frame that hosts the file at
   * `path`, or `null` when an update overtook its build.
   */
  #viewEntry(path: string): NodeHostEntry<HostedView> | Promise<NodeHostEntry<HostedView> | null> {
    const frameId = this.#routes.workflowHostFrameId(path);
    const kept = this.#views.get(frameId);
    if (kept !== undefined) {
      return kept.built?.entry ?? kept.building;
    }
    const record: HostViewRecord = {
      building: this.#routes.resolveHostRoute(path).then((route) => {
        const { view } = route.invocation.parameterized;
        const resolved = view === null ? 'unheld' : this.#routes.leaseView(view);
        const dropped = this.#views.get(frameId) !== record;
        // The routes return an overtaken host route to the read that started
        // its resolution, and the host builds no instance from it.
        const held = dropped || this.#routes.holdsHostRoute(route);
        if (dropped || resolved === 'retired' || !held) {
          if (!dropped) {
            this.#views.delete(frameId);
          }
          if (typeof resolved === 'object') {
            resolved[Symbol.dispose]();
          }
          if (!dropped && held && view !== null) {
            // The next resolve would return this host route again.
            throw new HostRouteViewRetiredError(view.frame);
          }
          return null;
        }
        const entry = new NodeHostEntry(
          new HostedView(new ViewInstanceNode(route.invocation, route.route, this), resolved),
        );
        record.built = { entry, route };
        return entry;
      }),
      built: null,
    };
    // A failed build is not kept, so the next lease resolves the host route again.
    record.building.catch(() => {
      if (this.#views.get(frameId) === record) {
        this.#views.delete(frameId);
      }
    });
    this.#views.set(frameId, record);
    return record.building;
  }

  #leaseOn(
    workflow: WorkflowNode,
    path: string,
    view: NodeHostEntry<HostedView>,
  ): WorkflowInstanceLease {
    const kept = this.#workflows.get(workflow.ref);
    if (
      kept !== undefined &&
      kept.value.instance.workflow === workflow &&
      kept.value.view === view
    ) {
      return new KeptInstanceLease(kept);
    }
    // The routes grant no lease on a workflow node that an update retired.
    // The lease is taken first, so such a node retires no entry in service.
    const resolved = this.#resolvedLease(workflow, path);
    if (kept !== undefined) {
      this.#retire(kept);
    }
    const entry = new NodeHostEntry(new HostedWorkflow(workflow, view, resolved, this));
    this.#workflows.set(workflow.ref, entry);
    return new KeptInstanceLease(entry);
  }

  /**
   * Retires the entries that the latest update of the routes made stale, and
   * removes them from the caches. A view build in flight stays: it checks its
   * own result when it settles.
   */
  #retireStale(): void {
    for (const [frameId, { built }] of this.#views) {
      if (built !== null && !this.#routes.holdsHostRoute(built.route)) {
        this.#views.delete(frameId);
        this.#retire(built.entry);
      }
    }
    for (const [ref, entry] of this.#workflows) {
      if (entry.value.stale) {
        this.#workflows.delete(ref);
        this.#retire(entry);
      }
    }
  }

  /**
   * Detaches the host from its routes and disposes the entries of both
   * caches and the instance of the empty view, whether or not leases are
   * open. An entry that was retired earlier is disposed when its last lease
   * is released.
   */
  protected override release(): void {
    this.#detach();
    this.#retiredLeased.clear();
    this.#unkeptInstances.clear();
    for (const entry of this.#workflows.values()) {
      entry[Symbol.dispose]();
    }
    this.#workflows.clear();
    for (const { built } of this.#views.values()) {
      built?.entry[Symbol.dispose]();
    }
    this.#views.clear();
    this.#emptyView?.[Symbol.dispose]();
    this.#emptyView = null;
  }
}
