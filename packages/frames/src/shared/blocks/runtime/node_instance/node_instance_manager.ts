import type { AbstractNode } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Context } from '../context/context.ts';
import type { BlockRuntimeZone } from '../zone/zone.ts';
import type { NodeInstance } from './node_instance.ts';

/**
 * Manages the tree of NodeInstances (both block and element).
 * Handles creation, reconciliation, and disposal — but has no
 * knowledge of rendering, errors, or snapshots.
 */
export class NodeInstanceManager {
  private readonly nodes = new Map<string, NodeInstance>();
  private readonly contexts = new Map<string, Context>();
  /**
   * The declared-id alias registry: a bidirectional map between a declared id
   * and the node id it names. Node ids stay positional (`$/0/panels/3`); a
   * declared id is an *alias* onto one, not the path itself. Kept both ways so
   * the id resolves to a node ({@link resolveNodeIdById}) and a node resolves
   * to its readable id ({@link aliasOf} / {@link readableId}).
   */
  private readonly nodeByAlias = new Map<string, string>();
  private readonly aliasByNode = new Map<string, string>();
  private readonly rootZone: BlockRuntimeZone;
  private readonly onDispose: ((nodeId: string) => void) | undefined;

  constructor(options: { rootZone: BlockRuntimeZone; onDispose?: (nodeId: string) => void }) {
    this.rootZone = options.rootZone;
    this.onDispose = options.onDispose;
  }

  get(nodeId: string): NodeInstance | undefined {
    return this.nodes.get(nodeId);
  }

  has(nodeId: string): boolean {
    return this.nodes.has(nodeId);
  }

  values(): IterableIterator<NodeInstance> {
    return this.nodes.values();
  }

  get nodesView(): ReadonlyMap<string, NodeInstance> {
    return this.nodes;
  }

  /** The node id a declared id resolves to, or `undefined` if unregistered. */
  resolveNodeIdById(id: string): string | undefined {
    return this.nodeByAlias.get(id);
  }

  /** The declared id registered for a node id, or `undefined`. */
  aliasOf(nodeId: string): string | undefined {
    return this.aliasByNode.get(nodeId);
  }

  /** All currently-registered declared ids. */
  listNodeIds(): string[] {
    return [...this.nodeByAlias.keys()];
  }

  /**
   * Register (or, when `id` is `undefined`, clear) a node's declared-id alias.
   * Idempotent, and updates cleanly when a node's id changes. Uniqueness and
   * validity are the engine's responsibility (it checks before calling), since
   * only it can surface the failure as a node error.
   */
  setAlias(nodeId: string, id: string | undefined): void {
    const prev = this.aliasByNode.get(nodeId);
    if (prev === id) {
      return;
    }
    if (prev !== undefined) {
      this.nodeByAlias.delete(prev);
      this.aliasByNode.delete(nodeId);
    }
    if (id !== undefined) {
      this.nodeByAlias.set(id, nodeId);
      this.aliasByNode.set(nodeId, id);
    }
  }

  /**
   * A concise, readable id for any node: the nearest ancestor (or the node
   * itself) that carries a declared-id alias, with this node's positional path
   * spliced on after it (e.g. `token_cost/body/0`). Falls back to the full
   * positional node id when no ancestor is aliased. Computed on demand, for
   * error and inspection reports and for the `noemata.node.path` span
   * attribute, whose producer holds the answer once an alias resolves.
   */
  readableId(nodeId: string): string {
    let current: string | undefined = nodeId;
    while (current !== undefined) {
      const alias = this.aliasByNode.get(current);
      if (alias !== undefined) {
        // `current` is an ancestor (or self), so its node id is a prefix of
        // `nodeId` — splice the positional remainder onto the alias.
        return alias + nodeId.slice(current.length);
      }
      current = this.nodes.get(current)?.identity.parentId ?? undefined;
    }
    return nodeId;
  }

  /**
   * Ensure a node instance exists for the given ID. If a compatible
   * instance already exists, returns it (updating parentId). Otherwise
   * disposes any existing instance and calls `create` to make a new one.
   *
   * Compatibility is determined by type: an instance is reusable if
   * its `identity.type` matches `type`.
   */
  ensureNode<T extends NodeInstance>(
    nodeId: string,
    type: string,
    parentId: string | null,
    create: () => T,
  ): T {
    const existing = this.nodes.get(nodeId);
    if (existing && existing.identity.type === type) {
      existing.identity.parentId = parentId;
      return existing as T;
    }

    if (existing) {
      this.dispose(nodeId);
    }

    const node = create();
    this.nodes.set(nodeId, node);
    return node;
  }

  /**
   * Diff old children against new children. Node ids are positional
   * (`${parentId}/${key}`), so a child's id is fixed by its key: a kept key
   * reuses its instance, a removed key is disposed. The map key matches what
   * {@link normalizeChildren} produced and what {@link SnapshotBuilder}
   * computes when walking the original children value.
   */
  reconcileChildren(node: NodeInstance, newChildren: Map<string, AbstractNode> | null): void {
    const oldKeys = new Set(node.output.childIds.keys());
    const newChildMap = new Map<string, string>();

    if (newChildren) {
      for (const key of newChildren.keys()) {
        newChildMap.set(key, `${node.identity.id}/${key}`);
        oldKeys.delete(key);
      }
    }

    for (const removedKey of oldKeys) {
      const removedId = node.output.childIds.get(removedKey);
      if (removedId) {
        this.dispose(removedId);
      }
    }

    node.output.childIds = newChildMap;
  }

  /**
   * Recursively dispose a node instance and all its descendants.
   */
  dispose(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (node) {
      for (const childId of node.output.childIds.values()) {
        this.dispose(childId);
      }
      node.dispose();
    }

    this.nodes.delete(nodeId);

    // Remove the context entry so resolveContext throws for disposed
    // nodes. Context disposal itself is handled by owners (hooks
    // useEffect cleanup for @block/context, engine for root).
    this.contexts.delete(nodeId);

    // Drop the declared-id alias this node held, if any.
    this.setAlias(nodeId, undefined);

    this.onDispose?.(nodeId);
  }

  /**
   * Dispose all node instances.
   */
  disposeAll(): void {
    for (const node of this.nodes.values()) {
      node.dispose();
    }
    this.nodes.clear();
    this.nodeByAlias.clear();
    this.aliasByNode.clear();
  }

  /**
   * Store a child context for a node. Used to associate a new context
   * scope with its node ID.
   */
  setContext(nodeId: string, context: Context): void {
    const existing = this.contexts.get(nodeId);
    if (existing && existing !== context) {
      throw new Error(
        `Context identity changed for node "${nodeId}". ` +
          `Nodes must be unmounted/remounted to change context identity.`,
      );
    }
    this.contexts.set(nodeId, context);
  }

  resolveContext(contextId: string): Context {
    const context = this.contexts.get(contextId);
    if (!context) {
      throw new Error(
        `Context not found for ID "${contextId}". ` +
          `Ensure a context is registered before rendering nodes that reference it.`,
      );
    }
    return context;
  }

  hasContext(nodeId: string): boolean {
    return this.contexts.has(nodeId);
  }

  resolveContextOrUndefined(contextId: string): Context | undefined {
    return this.contexts.get(contextId);
  }

  /**
   * The node id a context is registered under, or `undefined` when it is
   * not node-owned (e.g. the engine root context). Linear over the
   * registered contexts — only used by on-demand capture, never the render
   * path.
   */
  nodeIdOfContext(context: Context): string | undefined {
    for (const [nodeId, registered] of this.contexts) {
      if (registered === context) {
        return nodeId;
      }
    }
    return undefined;
  }

  resolveParentZone(parentId: string | null): BlockRuntimeZone {
    if (!parentId) {
      return this.rootZone;
    }
    const parentNode = this.nodes.get(parentId);
    return parentNode?.runtime.zone ?? this.rootZone;
  }
}
