import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { NodeHost } from '@noemata/std/node_host.ts';
import type { NodeHostLease } from '@noemata/std/node_host_entry.ts';
import type { DBEngine } from '../db/db_engine.ts';
import { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import type { FrameStore } from './frame_store.ts';
import { LookupViewRetiredError } from './view_lookup_host_errors.ts';
import type { StoreNodeHost } from './store_node_host.ts';

/**
 * The node host of the view instances that a lookup or a command builds
 * outside a page render and a workflow run: a table check, a param sample, a
 * rollup test, a resource analysis, a catalog expansion. Its lifetime is the
 * lookup or the command, which declares it with `using`.
 *
 * The host keeps every instance it discovered until its disposal, so its size
 * is the number of views the lookup reads.
 */
export class ViewLookupHost extends NodeHost implements StoreNodeHost {
  readonly #store: Pick<FrameStore, 'leaseView' | 'attachNodeHost'>;
  readonly #detach: () => void;
  /**
   * The instances the host built, which {@link markEntries} passes: each from its construction, before its
   * discovery settles. An instance leaves when its discovery fails, and all leave at the disposal of the host.
   */
  readonly #instances: ViewInstanceNode[] = [];

  /** `store` is the frame store that resolves the invocations the host builds instances of. */
  constructor(store: Pick<FrameStore, 'leaseView' | 'attachNodeHost'>) {
    super();
    this.#store = store;
    this.#detach = store.attachNodeHost(this);
  }

  /** The host retires no entry at an update: it keeps every instance until its disposal. */
  storeUpdated(): boolean {
    return false;
  }

  /** See `StoreNodeHost.markEntries`. */
  markEntries(mark: InternedMark): void {
    for (const instance of this.#instances) {
      mark.node(instance);
    }
  }

  /** Detaches the host from its store. The adopted instances and leases are disposed before. */
  protected override release(): void {
    this.#detach();
    this.#instances.length = 0;
  }

  /**
   * A new view instance, without a host route, of the invocation that
   * `resolve` reads from the store, with the resources of its tables
   * discovered by `engine`. The host owns the instance and holds a lease on
   * the store entry of the invocation's view node, and disposes the instance
   * and then releases the lease at its own disposal. It holds no lease for a
   * view node that the store holds no entry for (`'unheld'`).
   *
   * `resolve` is called again when a store update retired the view node
   * between its resolution and the lease, so each further call follows an
   * update. A failed discovery leaves no instance and no lease on the host.
   * @throws {NodeHostDisposedError} when the host is disposed.
   * @throws {LookupViewRetiredError} when `resolve` returns a retired view
   *   node a second time, as a resolver does that keeps its first result.
   */
  async discover(
    engine: Pick<DBEngine, 'discover'>,
    resolve: () => Promise<ViewInvocationNode>,
  ): Promise<ViewInstanceNode> {
    let retired: ViewNode | null = null;
    for (;;) {
      this.assertLive();
      const invocation = await resolve();
      const { view } = invocation.parameterized;
      const lease = view === null ? 'unheld' : this.#store.leaseView(view);
      if (view === null || lease !== 'retired') {
        return this.#discovered(engine, invocation, typeof lease === 'object' ? lease : null);
      }
      if (view === retired) {
        throw new LookupViewRetiredError(view.frame);
      }
      retired = view;
    }
  }

  /**
   * A new discovered view instance of `invocation`, which reads the view
   * node of `instance`: an invocation that the caller derived from the
   * invocation of `instance`. The host built `instance`, whose lease keeps
   * the view node undisposed for the new instance too.
   * @throws {NodeHostDisposedError} when the host is disposed.
   * @throws {TypeError} when `invocation` reads another view node than `instance`.
   */
  async discoverVariant(
    engine: Pick<DBEngine, 'discover'>,
    instance: ViewInstanceNode,
    invocation: ViewInvocationNode,
  ): Promise<ViewInstanceNode> {
    this.assertLive();
    if (instance.host !== this || invocation.parameterized.view !== instance.parameterized.view) {
      throw new TypeError('A variant reads the view node of an instance of the same lookup host.');
    }
    return this.#discovered(engine, invocation, null);
  }

  /**
   * Builds the instance of `invocation`, discovers it, and adopts it with
   * `lease`, the lease that the instance holds on its own, if any. Disposes
   * the instance and releases `lease` when the discovery fails or the host is
   * disposed during it.
   */
  async #discovered(
    engine: Pick<DBEngine, 'discover'>,
    invocation: ViewInvocationNode,
    lease: NodeHostLease | null,
  ): Promise<ViewInstanceNode> {
    const instance = new ViewInstanceNode(invocation, null, this);
    // A root of a mark from here on: an update can land during the discovery.
    this.#instances.push(instance);
    try {
      await engine.discover(instance);
      this.assertLive();
    } catch (error) {
      const index = this.#instances.indexOf(instance);
      if (index >= 0) {
        this.#instances.splice(index, 1);
      }
      instance[Symbol.dispose]();
      lease?.[Symbol.dispose]();
      throw error;
    }
    // Adopted before the instance, so the host releases it after it disposed the instance.
    if (lease !== null) {
      this.adopt(lease);
    }
    return this.adopt(instance);
  }
}
