import {
  BLOCK_DEFERRED,
  ELEMENT_FRAGMENT,
  ELEMENT_STATIC,
  isBlock,
  isElement,
  parseElement,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import {
  type NodeInstance,
  BlockNodeInstance,
  ElementNodeInstance,
} from './node_instance/node_instance.ts';
import type { RuntimeError } from './engine_errors.ts';

type SnapshotProps = {
  children?: SnapshotChildren;
  [x: string]: unknown;
};

export interface SnapshotNode {
  /**
   * Stable engine node id (the structural path, e.g. `$/0/0/items/3`).
   * Identical across reloads for unchanged tree structure, so consumers
   * can key persistent per-node state (e.g. reserved heights) on it.
   */
  id: string;
  type: string;
  /** Resolved props, including children as SnapshotNodes. Null for delegation or null result. */
  props: SnapshotProps | null;
  suspended?: boolean;
  error?: RuntimeError;
  debug?: SnapshotNodeDebug;
}

/**
 * Snapshot children can be arbitrarily nested structures of
 * `SnapshotNode`s, arrays, and records — mirroring the shape
 * of the original element children after deep traversal.
 */
export type SnapshotChildren = unknown;

interface SnapshotNodeDebug {
  nodeId: string;
  renderCount: number;
}

export interface Snapshot {
  root: SnapshotNode | null;
  /**
   * True when the engine is quiescent: no in-flight zone task, no render
   * queued, and no node suspended. Implies `!loading`.
   */
  settled: boolean;
  errorCount: number;
  /** True while any node is suspended — i.e. a query/block is loading or refetching. */
  loading: boolean;
}

export interface SnapshotBuildParams {
  rootNodeId: string | null;
  nodes: ReadonlyMap<string, NodeInstance>;
  settled: boolean;
  errorCount: number;
  loading: boolean;
}

interface CachedNodeInstance {
  version: number;
  snapshotNode: SnapshotNode;
  childRefs: (SnapshotNode | null)[];
}

/**
 * Builds snapshots from the engine's node map with per-node
 * caching. Unchanged subtrees reuse the same `SnapshotNode`
 * reference (structural sharing), enabling React.memo to skip
 * re-renders of unchanged components.
 */
export class SnapshotBuilder {
  private nodeCache = new Map<string, CachedNodeInstance>();

  removeNode(nodeId: string): void {
    this.nodeCache.delete(nodeId);
  }

  build(params: SnapshotBuildParams): Snapshot {
    const root = params.rootNodeId ? this.buildNode(params, params.rootNodeId) : null;

    return {
      root,
      settled: params.settled,
      errorCount: params.errorCount,
      loading: params.loading,
    };
  }

  private buildNode(params: SnapshotBuildParams, nodeId: string): SnapshotNode | null {
    const node = params.nodes.get(nodeId);
    if (!node) {
      return null;
    }

    // BlockNodeInstance with null element output and exactly one child.
    if (
      node instanceof BlockNodeInstance &&
      node.output.element === null &&
      node.output.childIds.size === 1
    ) {
      const childId = node.output.childIds.values().next().value!;
      const childNode = params.nodes.get(childId);

      // Block delegation (child is BlockNodeInstance) — completely transparent.
      if (childNode instanceof BlockNodeInstance) {
        return this.buildNode(params, childId);
      }

      // Element result (child is ElementNodeInstance).
      const childSnapshot = this.buildNode(params, childId);
      if (!childSnapshot) {
        return null;
      }

      // Fragment element: transparent when it stands for exactly one node —
      // that node takes the fragment's place. This position holds a single
      // `SnapshotNode`, so a fragment with several children stays as its own
      // node, with every child under its `children`. Array and record slots
      // inline a fragment through `resolveFragmentChildren` and never reach here.
      if (childSnapshot.type === ELEMENT_FRAGMENT && mayCollapse(node)) {
        const collapsed = singleFragmentChild(childSnapshot.props?.children);
        if (collapsed !== undefined) {
          return collapsed;
        }
      }

      // Non-fragment element, or a fragment kept whole: wrap with block node's state.
      const cached = this.nodeCache.get(nodeId);
      if (cached && this.isCacheValid(cached, node, [childSnapshot])) {
        return cached.snapshotNode;
      }

      const snapshotNode: SnapshotNode = {
        id: nodeId,
        type: childSnapshot.type,
        props: childSnapshot.props,
      };

      if (node.state.suspended) {
        snapshotNode.suspended = true;
      }
      if (node.state.error) {
        snapshotNode.error = node.state.error;
      }
      snapshotNode.debug = {
        nodeId,
        renderCount: node.state.renderCount,
      };

      this.nodeCache.set(nodeId, {
        version: node.state.version,
        snapshotNode,
        childRefs: [childSnapshot],
      });
      return snapshotNode;
    }

    // Resolve children into SnapshotNodes.
    const resolvedChildren = this.resolveChildren(params, node);
    const childRefs = this.collectChildRefs(resolvedChildren);

    // Cache check: version, child refs, and surfaced state flags all unchanged.
    const cached = this.nodeCache.get(nodeId);
    if (cached && this.isCacheValid(cached, node, childRefs)) {
      return cached.snapshotNode;
    }

    // Build snapshot from the node's element output.
    const { type, props } = this.buildNodeProps(params, node, resolvedChildren);

    const snapshotNode: SnapshotNode = {
      id: nodeId,
      type,
      props,
    };

    if (node.state.suspended) {
      snapshotNode.suspended = true;
    }

    if (node.state.error) {
      snapshotNode.error = node.state.error;
    }

    snapshotNode.debug = {
      nodeId,
      renderCount: node.state.renderCount,
    };

    this.nodeCache.set(nodeId, { version: node.state.version, snapshotNode, childRefs });
    return snapshotNode;
  }

  /**
   * Build the type and props for a snapshot node.
   * - ElementNode: type + props from output.element, children replaced
   * - BlockNodeInstance with no element: fallback to identity.type, null props
   */
  private buildNodeProps(
    params: SnapshotBuildParams,
    node: NodeInstance,
    resolvedChildren: SnapshotChildren | undefined,
  ): { type: string; props: SnapshotProps | null } {
    if (!node.output.element) {
      // BlockNodeInstance with null result (no element, no children). This is
      // the errored / still-loading case, and the only place a `@block/(deferred)`
      // node would surface its synthetic type — so it reports the authored block
      // that deferred it. Consumers key real behaviour off this: the renderer
      // picks its skeleton shape by type, and `noemata run` names pending nodes
      // by it.
      return { type: authoredType(params, node), props: null };
    }

    const { type, props: elementProps } = parseElement(node.output.element);

    if (resolvedChildren !== undefined) {
      const { children: _original, ...rest } = elementProps;
      return { type, props: { ...rest, children: resolvedChildren } };
    }

    // No children to resolve — strip the children key if present (it was empty)
    const { children: _stripped, ...rest } = elementProps;
    if (
      Object.keys(rest).length === 0 &&
      !Object.prototype.hasOwnProperty.call(elementProps, 'children')
    ) {
      return { type, props: elementProps };
    }
    return { type, props: rest };
  }

  /**
   * Resolve a node's children into snapshot values, preserving the
   * original structural shape. Recursively walks nested arrays and
   * plain objects, resolving block/element positions to SnapshotNodes.
   *
   * Fragment blocks in array positions are expanded (children inlined
   * into the parent array). Fragment blocks in other positions are
   * replaced by their resolved children at that key. The children of a
   * `keyed` fragment resolve to an array of the record's values.
   */
  private resolveChildren(
    params: SnapshotBuildParams,
    node: NodeInstance,
  ): SnapshotChildren | undefined {
    const { children, childIds } = node.output;
    if (!children) {
      return undefined;
    }

    const resolved = this.resolveValue(params, children, childIds, '');
    return isKeyedFragment(node) ? fragmentChildValues(resolved) : resolved;
  }

  /**
   * Recursively resolve a value from the original children structure.
   *
   * At each position, check the `childIds` map for a corresponding
   * node ID. If found, resolve the node. Otherwise, recurse into
   * arrays and plain objects.
   */
  private resolveValue(
    params: SnapshotBuildParams,
    value: unknown,
    childIds: Map<string, string>,
    prefix: string,
  ): unknown {
    // Container values always recurse — they aren't blocks/elements.
    if (Array.isArray(value)) {
      return this.resolveArray(params, value, childIds, prefix);
    }

    // A `DeferredNode` — `normalizeChildren` gave it a node, so resolve to it.
    if (typeof value === 'function') {
      const childId = childIds.get(prefix || '0');
      return childId ? this.buildNode(params, childId) : null;
    }

    if (value !== null && typeof value === 'object') {
      // Resolve to a single node only when the value itself is a block/element.
      // A container record may legitimately have a `'0'` key (e.g. children
      // keyed by an item id of `"0"`), which collides with the positional path
      // key `'0'` that `normalizeChildren` assigns a single root block — so we
      // must disambiguate by value shape, not by a `childIds` hit alone.
      const pathKey = prefix || '0';
      const childId = (isBlock(value) || isTraversableElement(value)) && childIds.get(pathKey);

      if (childId) {
        // Block/element at this position — resolve to SnapshotNode.
        // Fragments are unwrapped: their resolved children replace
        // the fragment at this position.
        const fragmentChildren = this.resolveFragmentChildren(params, childId);
        if (fragmentChildren !== undefined) {
          return fragmentChildren;
        }
        return this.buildNode(params, childId);
      }

      // Plain object — recurse into its keys.
      return this.resolveRecord(params, value as Record<string, unknown>, childIds, prefix);
    }

    // Primitive — pass through.
    return value;
  }

  /**
   * Resolve array children. Fragment blocks in array positions are
   * expanded: their children are flattened into the parent array.
   */
  private resolveArray(
    params: SnapshotBuildParams,
    value: unknown[],
    childIds: Map<string, string>,
    prefix: string,
  ): unknown[] | null {
    const list: unknown[] = [];

    for (let i = 0; i < value.length; i++) {
      const key = prefix ? `${prefix}/${i}` : String(i);
      const childId = childIds.get(key);

      if (childId) {
        // Block/element in array slot — fragments expand.
        const items = this.buildOrInlineFragmentArray(params, childId);
        for (const item of items) {
          if (item !== null) {
            list.push(item);
          }
        }
      } else {
        // Non-block value — recurse into nested structure.
        const resolved = this.resolveValue(params, value[i], childIds, key);
        if (resolved !== null && resolved !== undefined) {
          list.push(resolved);
        }
      }
    }

    if (list.length > 0) {
      return list;
    }
    // Preserve structurally empty arrays (the source had no items).
    // When the source had items but all resolved to nothing, return null.
    return value.length === 0 ? value : null;
  }

  /**
   * Resolve record children. Fragment blocks in record slots have
   * their resolved children placed at the fragment's key — they
   * are NOT spread into the parent record.
   */
  private resolveRecord(
    params: SnapshotBuildParams,
    value: Record<string, unknown>,
    childIds: Map<string, string>,
    prefix: string,
  ): Record<string, unknown> | null {
    const record: Record<string, unknown> = {};
    let hasEntries = false;

    for (const [k, v] of Object.entries(value)) {
      const key = prefix ? `${prefix}/${k}` : k;
      const childId = childIds.get(key);

      if (childId) {
        // Block/element in record slot.
        const fragmentChildren = this.resolveFragmentChildren(params, childId);
        if (fragmentChildren !== undefined) {
          // Fragment: replace with resolved children at this key.
          if (fragmentChildren !== null) {
            record[k] = fragmentChildren;
            hasEntries = true;
          }
        } else {
          // Non-fragment: resolve normally.
          const snapshot = this.buildNode(params, childId);
          if (snapshot) {
            record[k] = snapshot;
            hasEntries = true;
          }
        }
      } else {
        // Non-block value — recurse into nested structure.
        const resolved = this.resolveValue(params, v, childIds, key);
        if (resolved !== null && resolved !== undefined) {
          record[k] = resolved;
          hasEntries = true;
        }
      }
    }

    return hasEntries ? record : null;
  }

  /**
   * Build a child's SnapshotNode(s). If the child is a fragment,
   * inline its children (may expand the array).
   */
  private buildOrInlineFragmentArray(params: SnapshotBuildParams, childId: string): unknown[] {
    const fragmentChildren = this.resolveFragmentChildren(params, childId);
    if (fragmentChildren !== undefined) {
      return fragmentChildValues(fragmentChildren);
    }
    return [this.buildNode(params, childId)];
  }

  /**
   * If the node is a block that resolves to @element/fragment,
   * return the fragment element's resolved children.
   * Returns `undefined` if the node is NOT a fragment block.
   */
  private resolveFragmentChildren(
    params: SnapshotBuildParams,
    nodeId: string,
  ): SnapshotChildren | undefined {
    const fragment = fragmentElementOf(params, nodeId);
    if (!fragment) {
      return undefined;
    }
    return this.resolveChildren(params, fragment) ?? null;
  }

  /**
   * Recursively collect all `SnapshotNode` references from a
   * resolved children structure for cache comparison.
   */
  private collectChildRefs(children: SnapshotChildren | undefined): (SnapshotNode | null)[] {
    if (!children) {
      return [];
    }
    const refs: (SnapshotNode | null)[] = [];
    this.collectSnapshotRefs(children, refs);
    return refs;
  }

  private collectSnapshotRefs(value: unknown, refs: (SnapshotNode | null)[]): void {
    if (value === null || value === undefined) {
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        this.collectSnapshotRefs(item, refs);
      }
      return;
    }
    if (isSnapshotNode(value)) {
      refs.push(value);
      return;
    }
    if (typeof value === 'object') {
      for (const val of Object.values(value as Record<string, unknown>)) {
        this.collectSnapshotRefs(val, refs);
      }
    }
  }

  private childRefsMatch(a: (SnapshotNode | null)[], b: (SnapshotNode | null)[]): boolean {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }

  /**
   * The single home for cache-entry validity — every dimension a reused
   * `SnapshotNode` depends on. `version` covers props/children changes and the
   * `childRefs` must be referentially unchanged, but the surfaced state flags
   * must be compared too: `version` is deliberately NOT bumped on a suspend or
   * error-clear transition (`handleSuspension` / `clearErrors` in the engine),
   * so a version-only check would return the previous *resolved* snapshot and
   * mask the `suspended`/`error` flag the renderer needs to draw a loading or
   * error overlay over the (still preserved) stale props.
   */
  private isCacheValid(
    cached: CachedNodeInstance,
    node: NodeInstance,
    childRefs: (SnapshotNode | null)[],
  ): boolean {
    return (
      cached.version === node.state.version &&
      this.childRefsMatch(cached.childRefs, childRefs) &&
      (cached.snapshotNode.suspended ?? false) === node.state.suspended &&
      (cached.snapshotNode.error ?? null) === node.state.error
    );
  }
}

/**
 * The `@element/fragment` node a block resolves to, or `undefined` when it
 * resolves to anything else. Walks the delegation chain (a block resolving to a
 * block, and so on) so a fragment reached through a delegating block — the
 * `@block/context` a page wraps its body in, for instance — inlines its children
 * into the parent slot exactly like a directly authored fragment. The walk stops
 * at a node {@link mayCollapse} rejects, so a `@block/(deferred)` holding the
 * fragment element directly yields `undefined` here and keeps the snapshot node
 * carrying its `suspended` / `error`.
 */
function fragmentElementOf(params: SnapshotBuildParams, nodeId: string): NodeInstance | undefined {
  let node = params.nodes.get(nodeId);
  while (
    node instanceof BlockNodeInstance &&
    mayCollapse(node) &&
    node.output.element === null &&
    node.output.childIds.size === 1
  ) {
    node = params.nodes.get(node.output.childIds.values().next().value!);
  }
  if (!node?.output.element) {
    return undefined;
  }
  return node.identity.type === ELEMENT_FRAGMENT ? node : undefined;
}

/** Whether `node` is an `@element/fragment` whose children are list items by key. */
function isKeyedFragment(node: NodeInstance): boolean {
  const { element } = node.output;
  return (
    element !== null &&
    node.identity.type === ELEMENT_FRAGMENT &&
    parseElement(element).props.keyed === true
  );
}

/** The values a fragment's resolved `children` stand for, in order. */
function fragmentChildValues(children: SnapshotChildren): unknown[] {
  if (!children) {
    return [];
  }
  if (Array.isArray(children)) {
    return children;
  }
  if (isSnapshotNode(children)) {
    return [children];
  }
  return typeof children === 'object' ? Object.values(children) : [children];
}

/**
 * The single node a fragment's resolved `children` stand for, or `null` when
 * they hold none — the cases where a position that takes one `SnapshotNode` can
 * drop the fragment and keep the child. `undefined` when they hold more than one
 * value, or one that is not a node; the caller then keeps the fragment node
 * itself.
 */
function singleFragmentChild(children: SnapshotChildren): SnapshotNode | null | undefined {
  const values = fragmentChildValues(children);
  if (values.length === 0) {
    return null;
  }
  return values.length === 1 && isSnapshotNode(values[0]) ? values[0] : undefined;
}

/**
 * Whether a node may be collapsed out of the snapshot when its output is a
 * fragment. Collapsing returns the fragment's children and drops the node's own
 * `suspended` / `error` with them — harmless for a grouping fragment, fatal for
 * a `@block/(deferred)`: deferred work holds that state on behalf of the
 * boundary above it, so erasing the node would surface its failure ON the
 * boundary and the renderer would draw an error card INSTEAD of the boundary,
 * losing exactly what deferring the work bought.
 */
function mayCollapse(node: NodeInstance): boolean {
  return node.identity.type !== BLOCK_DEFERRED;
}

/**
 * The type to report for a node that produced no element: its own, unless it is
 * a `@block/(deferred)` — engine machinery a reducer created by handing its work
 * over as a `DeferredNode`, which borrows the identity of the block that
 * deferred it. Walks past the boundary element in between, and past a nested
 * deferred node, so it keeps looking rather than giving up on the first miss.
 */
function authoredType(params: SnapshotBuildParams, node: NodeInstance): string {
  if (node.identity.type !== BLOCK_DEFERRED) {
    return node.identity.type;
  }
  for (
    let current = parentInstance(params, node);
    current !== undefined;
    current = parentInstance(params, current)
  ) {
    if (current.identity.type !== BLOCK_DEFERRED && !(current instanceof ElementNodeInstance)) {
      return current.identity.type;
    }
  }
  // Unreachable with an intact tree: a deferred node always has an emitter.
  return node.identity.type;
}

function parentInstance(params: SnapshotBuildParams, node: NodeInstance): NodeInstance | undefined {
  const parentId = node.identity.parentId;
  return parentId === null ? undefined : params.nodes.get(parentId);
}

function isSnapshotNode(value: unknown): value is SnapshotNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'type' in value;
}

/** A non-static element — the engine creates a node for it (mirrors normalizeChildren). */
function isTraversableElement(value: unknown): boolean {
  return isElement(value) && Object.keys(value)[0] !== ELEMENT_STATIC;
}
