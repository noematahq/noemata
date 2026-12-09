import { NodeHost } from '@noemata/std/node_host.ts';
import type { NodeHostLease } from '@noemata/std/node_host_entry.ts';
import type { ViewNode } from '../view/model/view_node.ts';

/**
 * What a frame store answers to a request for a lease on a resolved node:
 *
 * - A lease on the cache entry in service that holds the node. The node
 *   stays undisposed until the holder releases the lease, and
 *   `NodeHostLease.retired` tells the holder that an update replaced the node.
 * - `'retired'` for a node of the store whose entry an update retired. The
 *   node is stale and can be disposed at any time, so the caller builds
 *   nothing from it and reads the current node from the store.
 * - `'unheld'` for a node that no cache entry of the store ever held: a node
 *   that code built on another node host, and a workflow node of an
 *   {@link UnkeptNodeHost}. The store does not dispose such a node, so its
 *   user holds no lease.
 */
export type ResolvedNodeLease = NodeHostLease | 'retired' | 'unheld';

/**
 * The node host of the resolved tier of one frame store and its `shared`
 * member: the view nodes with their parameterized views and resources, and
 * the workflow nodes. The store holds the host, keeps each resolved node in a
 * leased cache entry, and disposes the entries and then the host in
 * `FrameStore.dispose`.
 */
export class ResolvedNodeHost extends NodeHost {
  constructor() {
    super();
    // The store keeps the nodes of the host in its caches, so a store that is
    // collected without disposal is counted through its host.
    this.owning();
  }
}

/**
 * The node host of the workflow nodes that a frame store resolves from a
 * workflows file with a failed read. The cache of the store does not keep
 * such a file, because the next load may read it. No cache entry holds its
 * workflow nodes, the store grants no lease on them (`'unheld'`) and disposes
 * none of them, and the next load of the file builds new nodes. The store
 * holds one such host with its `shared` member and disposes it in
 * `FrameStore.dispose`.
 */
export class UnkeptNodeHost extends NodeHost {}

/**
 * The value of a view entry of a frame store: the view node, and the leases
 * that the entry holds on the entries of the view nodes that the node reads.
 * Those are its imports and, in a store with local files, the published view
 * of its frame. Disposing the value disposes the view node and then releases
 * the leases, so a view node that the node reads is disposed after it.
 */
export class ResolvedView implements Disposable {
  readonly view: ViewNode;
  readonly #reads: readonly Disposable[];

  constructor(view: ViewNode, reads: readonly Disposable[]) {
    this.view = view;
    this.#reads = reads;
  }

  [Symbol.dispose](): void {
    this.view[Symbol.dispose]();
    for (const lease of this.#reads) {
      lease[Symbol.dispose]();
    }
  }
}
