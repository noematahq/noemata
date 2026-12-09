import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ViewRelationNode } from '../../view/model/view_relation_node.ts';
import type { ResolvedResourceEntry } from './declared_resources.ts';
import { qualifiedResourceName, resourceTableRef } from './declared_resources.ts';
import type { ResourceTable } from './resolve_resource_table.ts';
import type { RollupOffer } from './rollup_offer.ts';

/**
 * A resolved resources-file entry and the relation its alias resolves to in
 * the parameterized view of the hosting route.
 */
export interface ResourceNodeBody {
  readonly entry: ResolvedResourceEntry;
  /**
   * The bound relation the alias resolves to under the hosting route, with
   * the route predicates folded into its predicate, its physical table, and
   * the route's values.
   */
  readonly table: ResourceTable;
  /** Workspace path of the resources file. */
  readonly path: string;
  /** Frame id of the route that holds the resources file. */
  readonly frameId: string;
}

/**
 * One resolved resources-file entry bound to the relation its alias names
 * in the view of the frame hosting the file, and to the values of the file's
 * host route. The hosting frame authored that relation, and queries reach
 * the entry through the chains that include it. A relation builds the nodes
 * of its entries on the first read (`relationResources`), and the view node
 * of the relation disposes them with itself. A node that a command builds
 * for a declaration it takes as input is kept by no relation, and no code
 * disposes it.
 *
 * Disposing the node releases the column key and the driver facts, and a
 * later read that would build one of them throws `NodeHostDisposedError`.
 */
export class ResourceNode
  extends QueryObjectNode<'resource', ResourceNodeBody>
  implements HostedNode
{
  #disposed = false;
  #ref: string | undefined;
  /** See {@link driverFacts}. */
  #driverFacts: object | undefined;
  /** See {@link columnKey}; `undefined` before the first read. */
  #columnKey: string | null | undefined;
  /** See {@link rollupOffer}. */
  #rollupOffer: RollupOffer | undefined;

  constructor(body: ResourceNodeBody) {
    super('resource', body);
  }

  /** Passes the entry, the table, the kept driver facts and the kept rollup offer to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body.entry);
    mark.value(this.body.table);
    mark.value(this.#driverFacts);
    mark.value(this.#rollupOffer);
  }

  /**
   * The entry, the resources file's path, which with the entry key names the
   * declaration, and the physical and bound tables the alias resolves to.
   */
  protected override keyContent(): unknown {
    const { entry, path, table } = this.body;
    return [entry, path, table.physical, table.table];
  }

  /** The resolved entry. */
  get entry(): ResolvedResourceEntry {
    return this.body.entry;
  }

  /** The node host that owns the resource: the host of the view node of {@link viewRelation}. */
  get host(): NodeHost {
    return this.viewRelation.view.host;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Releases the driver facts and the column key, and disposes the rollup offer. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#driverFacts = undefined;
    this.#columnKey = undefined;
    const offer = this.#rollupOffer;
    this.#rollupOffer = undefined;
    offer?.[Symbol.dispose]();
  }

  /** @throws {NodeHostDisposedError} when the resource is disposed. */
  static #assertLive(node: ResourceNode): void {
    if (node.#disposed) {
      throw new NodeHostDisposedError(`The resource ${node.ref}`);
    }
  }

  /**
   * The facts the database driver keeps for this resource, which `create`
   * builds on the first read.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result and returns it for every later `create`. A resource is
   * resolved for one database, so one driver reads the slot and passes one
   * `create`. The resource node owns the entry, and disposing the node
   * releases it.
   * @throws {NodeHostDisposedError} for a read that would build the facts of
   *   a disposed resource.
   */
  driverFacts<T extends object>(create: () => T): T {
    if (this.#driverFacts === undefined) {
      ResourceNode.#assertLive(this);
      this.#driverFacts = create();
    }
    return this.#driverFacts as T;
  }

  /**
   * The key under which discovery files the installed column that stores
   * this declaration's expression, which `key` computes on the first read
   * (`DBResourceDriver.columnKey`), or `null` for a declaration that stores
   * no expression.
   *
   * This is a cache of one entry without a key: the node keeps the first
   * result and returns it for every later `key`. A resource is resolved for
   * one database, so one driver reads the slot and passes one `key`. The
   * resource node owns the entry, and disposing the node releases it.
   * @throws {NodeHostDisposedError} for a read that would compute the key of
   *   a disposed resource.
   */
  columnKey(key: (declaration: ResourceNode) => string | null): string | null {
    if (this.#columnKey === undefined) {
      ResourceNode.#assertLive(this);
      this.#columnKey = key(this);
    }
    return this.#columnKey;
  }

  /**
   * The rollup offer of the declaration, which `create` builds on the first
   * read (see `rollupOffer` in `rollup_offer.ts`).
   *
   * This is a cache of one entry without a key: the node keeps the first
   * result and returns it for every later `create`. A resource is resolved
   * for one database, so one driver builds the offer. The offer depends on
   * the declaration, its bound view table and the driver's deployment alone,
   * which do not change for the node. The resource node owns the entry, and
   * disposing the node disposes the offer.
   * @throws {NodeHostDisposedError} for a read that would build the offer of
   *   a disposed resource.
   */
  rollupOffer(create: (resource: ResourceNode) => RollupOffer): RollupOffer {
    this.recordCall('rollupOffer', this.#rollupOffer !== undefined);
    if (this.#rollupOffer === undefined) {
      ResourceNode.#assertLive(this);
      this.#rollupOffer = create(this);
    }
    return this.#rollupOffer;
  }

  /** The path of the resources file that declares the entry. */
  get path(): string {
    return this.body.path;
  }

  /**
   * The entry as `<path>#<key>`.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * string from the first read, which depends on the path and the entry's
   * key alone. The resource node owns it, and it stays readable after the
   * disposal of the node.
   */
  get ref(): string {
    return (this.#ref ??= qualifiedResourceName(this.body.path, this.entry.key));
  }

  get enabled(): boolean {
    return this.entry.enabled;
  }

  get table(): ResourceTable {
    return this.body.table;
  }

  /** The view table the entry binds to. */
  get viewRelation(): ViewRelationNode {
    return this.body.table.viewRelation;
  }

  /** The physical table at the root of {@link viewRelation}'s chain. */
  get physical(): string {
    return this.body.table.physical;
  }

  get frameId(): string {
    return this.body.frameId;
  }

  /** {@link viewRelation} as `<frame>#<name>`. */
  get bound(): string {
    return viewTableRef(this.viewRelation);
  }
}

/** `table` as `<frame>#<name>`, with the frame that authored it. */
export function viewTableRef(table: ViewRelationNode): string {
  return resourceTableRef(table.frame, table.name);
}
