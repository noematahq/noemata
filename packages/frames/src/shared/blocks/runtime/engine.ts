import { defer, of, Subject, type Subscription } from 'rxjs';
import { isPromise } from '@noemata/std/is_promise.ts';
import { hasAbortCause } from '@noemata/std/abort.ts';
import {
  METER_SCOPE_FRAMES,
  recordException,
  withNodeTelemetryContext,
  type NodeTelemetryContext,
} from '@noemata/telemetry';
import {
  ATTR_NOEMATA_NODE_ID,
  ATTR_NOEMATA_NODE_PATH,
  ATTR_NOEMATA_SOURCE_PATH,
  ATTR_NOEMATA_SOURCE_POINTER,
} from '@noemata/telemetry/semconv';
import { NODE_ID_PATTERN } from '@noemata/frames-schema/schema_documents.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import {
  type AbstractElement,
  type AbstractNode,
  BLOCK_ACTION,
  BLOCK_CONTEXT,
  BLOCK_DEFERRED,
  isBlock,
  type NodeKind,
  parseNode,
} from '@noemata/frames/shared/blocks/runtime/node.ts';
import {
  extendedTemplateDocuments,
  TemplateRegistryContext,
  TemplateRegistry,
} from '../../templates/template_registry.ts';
import type { FrameResolver } from '../../db/frame_resolver.ts';
import type { SourceLocatableDocument } from '../../document/source_document.ts';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import { shallowEqual } from '../util/shallow_equal.ts';
import {
  createTimerangeEvaluation,
  TIMERANGE_EVALUATION_CONTEXT_KEY,
} from './timerange_context.ts';
import '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import { collectNodeCaptureReads } from './capture/collect_node_capture_reads.ts';
import { collectLocalTemplates } from './capture/local_templates.ts';
import type { NodeCapture } from './capture/node_capture.ts';
import { Context } from './context/context.ts';
import { peekContext } from './context/peek_context.ts';
import { TimerangeClockContext } from './timerange_clock.ts';
import { DuplicateNodeIdError, InvalidNodeIdError } from './node_id_errors.ts';
import {
  type NodeInstance,
  BlockNodeInstance,
  ElementNodeInstance,
} from './node_instance/node_instance.ts';
import { NodeInstanceManager } from './node_instance/node_instance_manager.ts';
import { type AbstractNodeChildren, normalizeChildren } from './normalize_children.ts';
import {
  type ReducerResult,
  type Reducer,
  type NodeResolution,
  type DeferredNode,
} from './reducer.ts';
import type { Registry } from './registry.ts';
import { RuntimeError, BlockSuspendSignal, ExpressionError } from './engine_errors.ts';
import { type Snapshot, SnapshotBuilder } from './snapshot.ts';
import type { NodeSourceLocation } from './node_source_location.ts';
import { BlockRuntimeZone } from './zone/zone.ts';
import { FrameResolverContext, FrameRuntimeContext } from './db_runtime_context.ts';
import { ExpressionRegistryContext } from './expression_registry_context.ts';
import {
  RenderSessionContext,
  type RenderSession,
  type RenderSessionSource,
} from './render_session.ts';
import { ErrorRecoveryContext, type ErrorRecoverySource } from './error_recovery_context.ts';
import type { ExpressionInstanceClass } from './expressions/expression_instance.ts';
import { UpdateBatch } from './expressions/update_batch.ts';

// TODO: this is needed to prevent TDZ when importing schemas

const MAX_SETTLE_ITERATIONS = 10_000;

/** Whether this render is handing a node different props than it last resolved with. */
function propsChanged(instance: NodeInstance, props: Record<string, unknown>): boolean {
  return instance.input !== null && !shallowEqual(instance.input, props);
}

/**
 * The reducer for a synthetic `@block/(deferred)`: run the thunk the parent deferred.
 * It executes inside this node's own hooks cycle, so it may use hooks, suspend,
 * publish a context, and fail without touching the node that emitted it.
 */
const DEFERRED_REDUCER: Reducer = {
  reduce: (props) => (props as { render: DeferredNode }).render(),
};

/**
 * The Engine is the tree walker that renders a root block definition
 * into a stateful tree of node instances. It manages:
 *
 * - **Render scheduling**: microtask-coalesced render cycles
 * - **Reducer invocation**: calling reducers and processing results
 * - **Error boundaries**: per-node error isolation, and recovery — an errored
 *   node remounts on a props change or a {@link resetErroredNodes} call
 * - **Suspension**: deferred rendering via `BlockSuspendSignal`
 * - **Partial updates**: only dirty nodes are re-resolved; clean
 *   subtrees are skipped via `dirty` / `hasDirtyDescendants` flags.
 * - **Lazy snapshot**: consumers pull via `buildSnapshot()`
 *
 * Node lifecycle (create, reconcile, dispose) is delegated to
 * {@link NodeInstanceManager}.
 */
export class Engine {
  /**
   * Emits after each render cycle completes. Consumers that need
   * snapshots should subscribe and call `buildSnapshot()`:
   *
   * ```ts
   * engine.renderComplete$.pipe(
   *   debounceTime(16),
   *   map(() => engine.buildSnapshot()),
   * )
   * ```
   */
  readonly renderComplete$ = new Subject<void>();

  private readonly registries: {
    reducer: Registry<Reducer>;
    compiler: Registry<ExpressionInstanceClass>;
  };
  private readonly frameResolver: FrameResolver;
  private readonly onError: ((error: RuntimeError) => void) | undefined;

  private readonly nodeInstanceManager: NodeInstanceManager;
  private readonly erroredNodeIds = new Set<string>();
  private errorCount = 0;
  private readonly snapshotBuilder = new SnapshotBuilder();

  /**
   * Nodes armed to remount on the next render — see {@link resetErroredNodes}.
   */
  private readonly pendingRetries = new Set<string>();

  /**
   * True while a render pass is executing. A render's own writes must not ask
   * for a retry: a remounted subtree re-publishes what it reads (a
   * `@block/search` re-registering its filter), and treating that as an input
   * change would make each retry arm the next one. Nothing user-driven can
   * arrive here — a render pass is synchronous, so a click or a landing query
   * cannot interleave with it.
   */
  private rendering = false;

  private readonly rootZone: BlockRuntimeZone;

  /**
   * The update batch of every block's hooks, so an update in one block, such
   * as a row refresh, holds the stages of the blocks it renders per row.
   */
  private readonly batch = new UpdateBatch();

  private rootContext: Context;

  private lastRoot: AbstractBlock | null = null;
  /**
   * Context entries the host supplies with the render — see {@link render}.
   * Held here rather than wrapped around {@link lastRoot} so they publish from
   * the root wrapper node the engine already renders, leaving every node id in
   * the caller's tree where it was.
   */
  private rootExtend: ContextExtend = {};
  private renderScheduled = false;
  private disposed = false;

  /**
   * Render-session tracking. The SESSION is this engine's lifetime — one page
   * view — identified by {@link renderSessionId} (stable across refreshes,
   * fresh per engine). A RENDER is one settle burst within it: a maximal run of
   * activity from leaving the settled state until settling again.
   * {@link renderIndex} is the 0-based render within the session (`-1` before
   * any work, `0` the initial render), advanced from a single guard so a burst
   * driven by a render cycle and one driven by an out-of-cycle re-query share
   * one index.
   */
  private readonly renderSessionId = crypto.randomUUID();
  private renderIndex = -1;
  private renderSessionActive = false;

  /** Retries errored nodes on each workspace file change; ended by {@link dispose}. */
  private readonly fileChanges: Subscription;

  constructor(options: {
    registries: {
      reducer: Registry<Reducer>;
      compiler: Registry<ExpressionInstanceClass>;
    };
    frameResolver: FrameResolver;
    onError?: (error: RuntimeError) => void;
  }) {
    this.registries = options.registries;
    this.frameResolver = options.frameResolver;

    this.onError = options.onError;

    this.rootZone = new BlockRuntimeZone({
      parent: null,
      onSettle: () => {},
      onInvalidate: () => {
        this.scheduleRender();
      },
    });

    this.rootContext = this.createNewRootContext();

    this.nodeInstanceManager = new NodeInstanceManager({
      rootZone: this.rootZone,
      onDispose: (nodeId) => this.onNodeDisposed(nodeId),
    });

    // A failed file read or catalog listing ends its subscription, so retry
    // errored blocks after each workspace file change.
    this.fileChanges = this.frameResolver.fileChanges$.subscribe(() => this.resetErroredNodes());
  }

  /**
   * The ambient telemetry context for a node's work. Built here, outside the
   * cycle that runs it, so the `nodePath` producer captures the id and the
   * engine rather than the cycle's scope — a query subscription keeps this
   * object for its lifetime, and the cycle's scope holds the node instance and
   * its resolved props.
   *
   * The producer runs once per recorded span and walks the node's ancestors, so
   * it holds on to the alias once one resolves. An answer equal to the position
   * is not held: that is what a node whose declaring cycle has not registered
   * its alias yet reads, and the next span should see the alias.
   */
  private nodeTelemetryContext(nodeId: string, nodeType: string): NodeTelemetryContext {
    let aliased: string | undefined;
    return {
      nodeId,
      nodeType,
      nodePath: () => {
        if (aliased === undefined) {
          const path = this.readableNodeId(nodeId);
          if (path === nodeId) {
            return path;
          }
          aliased = path;
        }
        return aliased;
      },
    };
  }

  private createNewRootContext() {
    const context = new Context();
    context.set(ExpressionRegistryContext, of(this.registries.compiler));
    context.set(FrameResolverContext, of(this.frameResolver));
    context.set(
      RenderSessionContext,
      of<RenderSessionSource>({ begin: () => this.beginRenderSession() }),
    );
    context.set(
      ErrorRecoveryContext,
      of<ErrorRecoverySource>({ resetErroredNodes: () => this.resetErroredNodes() }),
    );
    // Every render resolves relative bounds against *some* instant, whether or
    // not a window is in scope, so the root always carries one. A frame that
    // opens its own window scope shadows this with its own, which is what the
    // picker invalidates.
    //
    // Created on first read, after the host has had the chance to seed a
    // `TimerangeClock` on this context.
    context.set(
      TIMERANGE_EVALUATION_CONTEXT_KEY,
      defer(() => of(createTimerangeEvaluation(peekContext(context, TimerangeClockContext)))).pipe(
        abortableShareReplay(),
      ),
    );
    // The frame runtime, DB engine and template registry are NOT seeded
    // here — they are established per-subtree by `@block/frame`, which
    // injects them via a `@block/context` extend map.
    return context;
  }

  getRootContext() {
    return this.getContext();
  }

  /**
   * Look up a context by its node id (e.g. `$/0`). Returns the root
   * context if no id is provided. Throws if no context is registered
   * at that node id.
   */
  getContext(nodeId?: string): Context {
    return nodeId ? this.nodeInstanceManager.resolveContext(nodeId) : this.rootContext;
  }

  /**
   * Look up a context by the `id` declared on its `@block/context`
   * block. Throws if no node with that id is registered, or if the node
   * with that id is not a context (e.g. a panel that declared the id).
   */
  getContextById(id: string): Context {
    const nodeId = this.nodeInstanceManager.resolveNodeIdById(id);
    if (!nodeId) {
      throw new Error(`No node with id "${id}" is registered`);
    }
    const context = this.nodeInstanceManager.resolveContextOrUndefined(nodeId);
    if (!context) {
      // The id resolves, but to a panel/viz node — declared ids share one
      // registry across block types — not a `@block/context`.
      throw new Error(
        `Node with id "${id}" is a "${this.nodeInstanceManager.get(nodeId)?.identity.type}", not a @block/context`,
      );
    }
    return context;
  }

  /** Resolve a declared `id` to the (positional) node id it aliases. */
  resolveNodeIdById(id: string): string | undefined {
    return this.nodeInstanceManager.resolveNodeIdById(id);
  }

  /** The node instance a declared `id` resolves to, or `undefined`. */
  getNodeById(id: string): NodeInstance | undefined {
    const nodeId = this.nodeInstanceManager.resolveNodeIdById(id);
    return nodeId ? this.nodeInstanceManager.get(nodeId) : undefined;
  }

  /** All declared ids currently registered in this view. */
  listNodeIds(): string[] {
    return this.nodeInstanceManager.listNodeIds();
  }

  /**
   * The error of the first node to enter the errored state, or `undefined`
   * when none holds one. Read by a host that reports the render's outcome
   * (see `useEngineSnapshot`), which has only `Snapshot.errorCount`.
   */
  firstError(): RuntimeError | undefined {
    for (const nodeId of this.erroredNodeIds) {
      const error = this.nodeInstanceManager.get(nodeId)?.state.error;
      if (error) {
        return error;
      }
    }
    return undefined;
  }

  /**
   * A concise, readable id for a node — the nearest declared-id alias plus the
   * positional remainder (e.g. `token_cost/body/0`), or the raw node id when no
   * ancestor is aliased. For error and inspection reports.
   */
  readableNodeId(nodeId: string): string {
    return this.nodeInstanceManager.readableId(nodeId);
  }

  /**
   * Set the root block and schedule a render. Marks the root node
   * dirty so the entire tree is re-resolved. Clears any errors
   * so errored nodes are retried on the next cycle.
   *
   * `extend` publishes context entries from the root wrapper the engine already
   * renders, for what the host knows about this render rather than about any
   * block in it — today the route still to render below it (see
   * `route_context.ts`). They travel with the render, so a host changes one by
   * rendering again, and `Context.publish` is a no-op for an identical source.
   * Wrapping the root block in a `@block/context` instead would push every node
   * in the tree one segment deeper, discarding the per-node state keyed on those
   * ids (reserved heights, local state).
   */
  render(root: AbstractBlock, options: { extend?: ContextExtend } = {}): void {
    this.lastRoot = root;
    this.rootExtend = options.extend ?? {};
    this.clearErrors();
    // Only mark the root context wrapper dirty — renderNode will
    // propagate dirty flags to blocks whose props have changed.
    const rootInstance = this.nodeInstanceManager.get('$');
    if (rootInstance) {
      rootInstance.markDirty();
    }
    this.scheduleRender();
  }

  /**
   * Build a snapshot from the current engine state. Returns a cached
   * snapshot if the tree hasn't changed since the last build.
   */
  buildSnapshot(): Snapshot {
    const loading = this.hasSuspendedNodes();
    return this.snapshotBuilder.build({
      // Skip the internal @block/context wrapper — expose the user's
      // root block as the snapshot root. The user's root sits at the
      // wrapper's only child; its node id segment is either positional
      // (`0`) or the `id` declared on the wrapped `@block/context`.
      rootNodeId: this.lastRoot ? this.resolveUserRootNodeId() : null,
      nodes: this.nodeInstanceManager.nodesView,
      settled: this.isSettledNow(loading),
      errorCount: this.errorCount,
      loading,
    });
  }

  /**
   * Whether the engine is quiescent: no in-flight zone task, no render queued,
   * and no node left suspended. The single definition of "settled" behind
   * {@link buildSnapshot}, {@link waitUntilSettled}, and render-session
   * boundaries.
   *
   * Suspension is its own condition because a *promise-less* one holds no zone
   * task: {@link handleSuspension} registers a wake-up task only for a signal
   * that carries a promise, and the one `useAsyncValue` throws over a pending
   * `useObservable` carries none — it relies on the subscription's first
   * emission to invalidate the zone. Between the suspend and that emission the
   * engine has no tracked work and nothing queued, so on the first two
   * conditions alone it reads as settled while the node still holds no value.
   *
   * @param loading Pass a `hasSuspendedNodes()` result already computed by the
   *   caller; omit to compute it here.
   */
  private isSettledNow(loading: boolean = this.hasSuspendedNodes()): boolean {
    return this.rootZone.isSettled() && !this.renderScheduled && !loading;
  }

  /**
   * The current render (session id + render index), or `null` before any work
   * has run. Does not start a render — {@link useEngineSnapshot} reads it to tag
   * the `frame.render` span for a burst a query already opened.
   */
  getRenderSession(): RenderSession | null {
    if (this.renderIndex < 0) {
      return null;
    }
    return { sessionId: this.renderSessionId, index: this.renderIndex };
  }

  /**
   * The current render, starting a new one if the engine is idle. Backs the
   * {@link RenderSessionContext} source `@expr/query` reads at execution time,
   * so an out-of-cycle re-query opens (or joins) the right render.
   */
  private beginRenderSession(): RenderSession {
    this.markRenderSessionActive();
    return this.getRenderSession()!;
  }

  /** Advance to the next render iff no burst is currently in progress. */
  private markRenderSessionActive(): void {
    if (!this.renderSessionActive) {
      this.renderIndex++;
      this.renderSessionActive = true;
    }
  }

  /** Whether any node is currently suspended (a query/block loading or refetching). */
  private hasSuspendedNodes(): boolean {
    for (const node of this.nodeInstanceManager.nodesView.values()) {
      if (node.state.suspended) {
        return true;
      }
    }
    return false;
  }

  private resolveUserRootNodeId(): string | null {
    const wrapper = this.nodeInstanceManager.get('$');
    if (!wrapper) {
      return null;
    }
    const firstChild = wrapper.output.childIds.values().next();
    return firstChild.done ? null : firstChild.value;
  }

  /**
   * Wait for the engine to fully settle: all zone tasks complete, no pending
   * render scheduled, and no node left suspended.
   *
   * A suspension whose wake-up never arrives therefore times out here rather
   * than returning early over a node that holds no value.
   */
  async waitUntilSettled(): Promise<void> {
    let remaining = MAX_SETTLE_ITERATIONS;

    while (!this.isSettledNow()) {
      remaining--;
      if (remaining <= 0) {
        const suspended = this.suspendedNodeLabels();
        throw new Error(
          `Engine did not settle within ${MAX_SETTLE_ITERATIONS} iterations. ` +
            `Possible infinite render loop, or a suspension that never woke. ` +
            `renderScheduled=${this.renderScheduled}, ` +
            `zoneSettled=${this.rootZone.isSettled()}` +
            (suspended.length > 0 ? `, suspended=[${suspended.join(', ')}]` : ''),
        );
      }
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }

  /**
   * Source locations (or readable ids) and types of every suspended node.
   *
   * Covers the whole instance map, not just the user root's subtree — the
   * internal `@block/context` wrapper is outside the snapshot, and it is what
   * stays suspended while a cold frame load resolves its document.
   */
  suspendedNodeLabels(): string[] {
    const labels: string[] = [];
    for (const [nodeId, node] of this.nodeInstanceManager.nodesView) {
      if (node.state.suspended) {
        const source = this.getNodeSourceLocation(nodeId);
        const location = source
          ? `${source.path}:${source.line ?? 1}`
          : this.readableNodeId(nodeId);
        labels.push(`${location} (${node.identity.type})`);
      }
    }
    return labels;
  }

  dispose(): void {
    this.disposed = true;
    this.fileChanges.unsubscribe();
    this.nodeInstanceManager.disposeAll();
    this.rootContext.dispose();
    this.rootZone.dispose();
    this.renderComplete$.complete();
  }

  private scheduleRender(): void {
    if (this.renderScheduled || this.disposed) {
      return;
    }
    this.renderScheduled = true;

    queueMicrotask(() => {
      this.renderScheduled = false;
      if (this.disposed || !this.lastRoot) {
        return;
      }
      this.rendering = true;
      try {
        this.renderRootWrapper();
      } finally {
        this.rendering = false;
      }
      // A render session opens when a query executes (`beginRenderSession`) and
      // closes the moment the engine is quiescent again, so the next query
      // opens a fresh one. Checked after rendering so a cycle that scheduled
      // follow-up work keeps the session open.
      if (this.isSettledNow()) {
        this.renderSessionActive = false;
      }
      this.renderComplete$.next();
    });
  }

  /**
   * Render the root `@block/context` wrapper. This block creates
   * the root context via its reducer and delegates to the user's
   * root block as its child.
   */
  private renderRootWrapper(): void {
    const wrapperBlock = {
      [BLOCK_CONTEXT]: { extend: this.rootExtend, block: this.lastRoot },
    };
    this.renderNode('$', wrapperBlock, { parentId: null, contextId: '$' });
  }

  /**
   * Render a single node (block or element). Creates/reuses the
   * node instance, checks dirty state, resolves, and recurses
   * into children.
   *
   * The `contextId` identifies the nearest ancestor that
   * defines a context scope.
   * Elements have no independent invalidation — they are always
   * marked dirty so they re-resolve every time their parent does.
   */
  private renderNode(
    id: string,
    node: AbstractNode,
    options: { parentId: string | null; contextId: string },
  ): void {
    const { parentId, contextId } = options;
    const { kind, type, props } = parseNode(node);

    let instance = this.ensureNodeInstance({
      id,
      kind,
      type,
      parentId,
      contextId,
    });

    // Computed before `instance.input` is overwritten, and shared by both the
    // retry decision and the dirty check below.
    const inputChanged = propsChanged(instance, props);

    // A node holding an error is retried by REMOUNTING it: the failed instance
    // and its subtree are disposed so the reducer re-runs from a clean slate
    // against current inputs. Resuming in place would not work — the error tore
    // down the block's own streams (an rxjs error is terminal), so it has
    // nothing left to re-read. Armed by a props change, or by
    // {@link resetErroredNodes} when an ambient input has moved.
    if (instance.state.error && (this.pendingRetries.has(id) || inputChanged)) {
      this.nodeInstanceManager.dispose(id);
      instance = this.ensureNodeInstance({ id, kind, type, parentId, contextId });
    }

    instance.input = props;
    instance.node = node;

    // Blocks must re-resolve when their props change (shallow compare).
    // Elements have no independent invalidation — always re-resolve.
    if (kind === 'element' || inputChanged) {
      instance.markDirty();
    }

    // Skip a node still holding an error: nothing it reads has changed, so
    // re-running the reducer would only reproduce it.
    if (instance.state.error && !instance.state.suspended) {
      return;
    }

    // Partial update: skip clean nodes, walk dirty descendants.
    if (!instance.state.dirty) {
      if (instance.state.hasDirtyDescendants) {
        instance.state.hasDirtyDescendants = false;
        const effectiveContextId = this.resolveEffectiveContextId(instance, contextId);
        this.walkExistingChildren(instance, effectiveContextId);
      }
      return;
    }

    instance.state.dirty = false;
    instance.state.hasDirtyDescendants = false;

    const resolution =
      kind === 'block'
        ? this.resolveBlock(instance as BlockNodeInstance, type, props)
        : this.resolveElement(instance, node as AbstractElement, props);

    if (resolution === undefined) {
      // suspension or error
      return;
    }

    this.applyResolution(instance, resolution, contextId);
  }

  /**
   * Create or reuse a node instance for the given ID. Block instances
   * get their own zone + hooks + context; element instances inherit
   * the parent block's runtime.
   */
  private ensureNodeInstance({
    id,
    kind,
    type,
    parentId,
    contextId,
  }: {
    id: string;
    kind: NodeKind;
    type: string;
    parentId: string | null;
    contextId: string;
  }): NodeInstance {
    if (kind === 'block') {
      // Resolve before ensureNode — if ensureNode disposes an existing
      // node at this ID, it also deletes its context entry.
      const parentZone = this.nodeInstanceManager.resolveParentZone(parentId);

      // The root @block/context has no parent context — bootstrap with
      // an empty Context. Its reducer creates the real root context.
      const context =
        parentId === null ? this.rootContext : this.nodeInstanceManager.resolveContext(contextId);

      return this.nodeInstanceManager.ensureNode(id, type, parentId, () => {
        const zone = parentZone.child({
          onInvalidate: () => {
            this.markNodeDirty(blockInstance);
            this.scheduleRender();
          },
        });

        const blockInstance = new BlockNodeInstance({
          id,
          parentId,
          type,
          zone,
          context,
          batch: this.batch,
        });
        return blockInstance;
      });
    }

    const parentRuntime = this.nodeInstanceManager.get(parentId!)!.runtime;
    return this.nodeInstanceManager.ensureNode(
      id,
      type,
      parentId,
      () =>
        new ElementNodeInstance({
          id,
          parentId,
          type,
          parentBlockRuntime: parentRuntime,
        }),
    );
  }

  /**
   * Apply a NodeResolution: set output, register context if present,
   * and render children.
   *
   * Validation happens BEFORE any output state is mutated. If a declared
   * id is malformed or duplicates another node's id, the error is
   * recorded and `output.children` / `output.childIds` retain their
   * previous values — the snapshot continues to reflect the last
   * successful render. Hook effects from the just-completed reducer
   * cycle are NOT reset, since the reducer itself succeeded.
   */
  private applyResolution(
    instance: NodeInstance,
    resolution: NodeResolution,
    contextId: string,
  ): void {
    try {
      this.registerDeclaredId(instance);
    } catch (caught) {
      this.handleApplyError(instance, caught as Error);
      return;
    }

    let normalized: Map<string, AbstractNode> | null;
    try {
      normalized = normalizeChildren(resolution.children ?? undefined);
    } catch (caught) {
      this.handleApplyError(instance, caught as Error);
      return;
    }

    instance.output.children = resolution.children;

    if (resolution.context) {
      this.nodeInstanceManager.setContext(instance.identity.id, resolution.context);
    }

    this.markResolved(instance);

    const effectiveContextId = resolution.context ? instance.identity.id : contextId;
    this.renderChildren(instance, effectiveContextId, normalized);
  }

  /**
   * Register the declared `id` a block recorded via {@link useDeclaredId} as an
   * alias onto this node's (positional) id, or clear a previously-registered
   * one when the id is now absent. Raises {@link InvalidNodeIdError} for a
   * malformed id and {@link DuplicateNodeIdError} when the id already aliases a
   * different node. Idempotent, and updates cleanly when the id changes.
   *
   * Reads the id from the block's hooks (only blocks run reducers / declare
   * ids); elements never do. Validating here, after the reducer cycle, keeps a
   * duplicate/invalid id from resetting the just-completed reducer's hooks.
   */
  private registerDeclaredId(instance: NodeInstance): void {
    if (!(instance instanceof BlockNodeInstance)) {
      return;
    }
    const declaredId = instance.runtime.hooks.declaredId;
    const nodeId = instance.identity.id;
    if (this.nodeInstanceManager.aliasOf(nodeId) === declaredId) {
      return;
    }
    if (declaredId !== undefined) {
      if (!NODE_ID_PATTERN.test(declaredId)) {
        throw new InvalidNodeIdError({ id: declaredId, pattern: NODE_ID_PATTERN.source });
      }
      const existing = this.nodeInstanceManager.resolveNodeIdById(declaredId);
      if (existing !== undefined && existing !== nodeId) {
        throw new DuplicateNodeIdError({
          id: declaredId,
          existingNodeId: existing,
          conflictingNodeId: nodeId,
        });
      }
    }
    this.nodeInstanceManager.setAlias(nodeId, declaredId);
  }

  /**
   * Register the declared id of a block whose cycle did NOT complete (it
   * suspended or errored), so the error message, the debug panel, and
   * "open in debug" name the block rather than its positional path.
   *
   * Two deliberate asymmetries with {@link registerDeclaredId}, which runs on
   * the resolved path:
   *
   * - **Raises nothing.** The node already carries a more proximate error, and
   *   recording an id complaint over it would replace what the renderer draws
   *   while leaving the original in the telemetry. A real conflict still
   *   surfaces once the block resolves.
   * - **Only takes an alias, never clears one.** A reducer that threw before
   *   its `useDeclaredId` declares nothing this cycle; dropping the alias an
   *   earlier successful cycle established would be a regression.
   */
  private claimDeclaredId(instance: NodeInstance): void {
    if (
      !(instance instanceof BlockNodeInstance) ||
      instance.runtime.hooks.declaredId === undefined
    ) {
      return;
    }
    try {
      this.registerDeclaredId(instance);
    } catch (caught) {
      // Invalid or already claimed: keep the positional path, keep the error
      // that actually broke this node. Anything else is a genuine fault and
      // still propagates.
      if (!InvalidNodeIdError.is(caught) && !DuplicateNodeIdError.is(caught)) {
        throw caught;
      }
    }
  }

  /**
   * Resolve a dirty block: run its reducer. Returns
   * `NodeResolution` on success, `undefined` on suspension/error.
   */
  private resolveBlock(
    instance: BlockNodeInstance,
    type: string,
    props: Record<string, unknown>,
  ): NodeResolution | undefined {
    instance.output.element = null;

    // Clear stale suspension state. If this node was previously
    // suspended (e.g. from an async resolution), re-rendering means
    // the wake-up fired and we're retrying. Without this reset,
    // a NEW suspension in the same cycle would hit the
    // handleSuspension guard (`if (suspended) return`) and never
    // register its promise-based wake-up.
    instance.state.suspended = false;

    // A pending blocking task (the block's own query is in flight, or an
    // `extend` entry the block reads is re-executing; see
    // `zoneRevalidationDependent`) means the block's data is being
    // revalidated: suspend over the stale snapshot without running the
    // reducer — its inputs would replay the stale values anyway. No wake-up
    // promise is needed; the task's completion invalidates the node
    // (`zone.run`'s finally), re-rendering it once the fresh value landed.
    if (instance.runtime.zone.hasPendingBlockingTasks()) {
      this.handleSuspension(instance, new BlockSuspendSignal());
      return undefined;
    }

    // Get the reducer. A synthetic `@block/(deferred)` carries its own — the thunk
    // the parent handed over — so it needs no registry entry and can never be
    // pending. If a real one is still loading, suspend.
    const reducerOrPromise =
      type === BLOCK_DEFERRED ? DEFERRED_REDUCER : this.registries.reducer.get(type);
    if (isPromise(reducerOrPromise)) {
      this.handleSuspension(instance, new BlockSuspendSignal(reducerOrPromise));
      return undefined;
    }

    let result: ReducerResult;
    try {
      // Spans started by the reducer's work inherit this node's ID, type, and
      // readable path. Resolve the path per span because this cycle registers
      // the block's declared ID; spans from this cycle still use its position.
      result = withNodeTelemetryContext(
        this.nodeTelemetryContext(instance.identity.id, instance.identity.type),
        () => instance.runtime.hooks.cycle(() => reducerOrPromise.reduce(props)),
      );
    } catch (caught) {
      // `applyResolution` never runs for this cycle, so take the id the reducer
      // declared before it failed — and take it BEFORE recording, since
      // `RuntimeError` stamps its `readablePath` at construction and would
      // otherwise name the block by its positional path.
      this.claimDeclaredId(instance);
      if (BlockSuspendSignal.is(caught)) {
        this.handleSuspension(instance, caught);
        return undefined;
      }
      this.handleError(instance, caught as Error);
      return undefined;
    }

    // During revalidation, a reducer that starts a blocking task can pair new
    // props with the previous value of a stream whose new value is in flight.
    // Keep the previous render suspended until the task ends. A first render
    // resolves with its pending values.
    if (instance.state.renderCount > 0 && instance.runtime.zone.hasPendingBlockingTasks()) {
      this.handleSuspension(instance, new BlockSuspendSignal());
      return undefined;
    }

    return result;
  }

  /**
   * Resolve an element node: store the element, extract children.
   */
  private resolveElement(
    instance: NodeInstance,
    element: AbstractElement,
    elementProps: Record<string, unknown>,
  ): NodeResolution {
    if (instance.output.element !== element) {
      instance.output.element = element;
    }

    const childrenProp = (elementProps['children'] as AbstractNodeChildren | undefined) ?? null;
    return { children: childrenProp };
  }

  /**
   * Reconcile and render children. Dispatches each child to
   * `renderNode`.
   */
  private renderChildren(
    instance: NodeInstance,
    contextId: string,
    children: Map<string, AbstractNode> | null,
  ): void {
    this.nodeInstanceManager.reconcileChildren(instance, children);

    if (!children) {
      return;
    }

    for (const [key, child] of children) {
      // `childIds` was just populated by reconcileChildren — its value
      // is the child's actual node id, which may use a readable
      // segment instead of the positional key.
      const childId = instance.output.childIds.get(key);
      if (!childId) {
        continue;
      }
      this.renderNode(childId, child, {
        parentId: instance.identity.id,
        contextId,
      });
    }
  }

  private propagateHasDirtyDescendants(instance: NodeInstance): void {
    let currentId = instance.identity.parentId;
    while (currentId) {
      const ancestor = this.nodeInstanceManager.get(currentId);
      if (!ancestor) {
        break;
      }
      if (ancestor.state.hasDirtyDescendants) {
        break;
      }
      ancestor.state.hasDirtyDescendants = true;
      currentId = ancestor.identity.parentId;
    }
  }

  private markNodeDirty(instance: NodeInstance): void {
    instance.markDirty();
    this.propagateHasDirtyDescendants(instance);
  }

  private markResolved(instance: NodeInstance): void {
    if (instance.state.error) {
      instance.state.error = null;
      this.clearNodeError(instance.identity.id);
    }
    instance.state.suspended = false;
    instance.state.renderCount++;
    instance.state.version++;
  }

  /**
   * Remount every node currently holding an error on the next render. Called
   * through {@link ErrorRecoveryContext} by whoever publishes an ambient query
   * input — today the timerange and the filter set — when that input changes,
   * since a failed block has no live subscription left to notice on its own.
   *
   * Retries every errored node, not just those that read the changed input:
   * errors are rare and a retry is cheap, so tracking who read what would cost
   * more than the precision is worth. Ignored during a render pass, where the
   * only writes are the remounted subtree's own (see {@link rendering}).
   */
  resetErroredNodes(): void {
    if (this.rendering) {
      return;
    }
    let armed = false;
    for (const nodeId of this.erroredNodeIds) {
      const instance = this.nodeInstanceManager.get(nodeId);
      if (!instance) {
        continue;
      }
      this.pendingRetries.add(nodeId);
      this.markNodeDirty(instance);
      armed = true;
    }
    // No errored node means nothing to re-render: scheduling anyway would run a
    // full render pass — and re-resolve the root `@block/context`, whose props
    // are rebuilt each pass — on every filter and timerange change, which is
    // exactly the block re-cycle the query pipeline avoids.
    if (armed) {
      this.scheduleRender();
    }
  }

  /**
   * Drop every trace of a node's errored episode: its error-count entry and any
   * armed retry. The single path shared by recovery, disposal and
   * {@link clearErrors}, so the three can't drift.
   */
  private clearNodeError(nodeId: string): void {
    if (this.erroredNodeIds.delete(nodeId)) {
      this.errorCount--;
    }
    this.pendingRetries.delete(nodeId);
  }

  /**
   * Walk existing children to reach dirty descendants when the
   * parent itself is clean. Block children are re-rendered via
   * `renderNode`; element children just recurse.
   */
  private walkExistingChildren(instance: NodeInstance, contextId: string): void {
    for (const [, childId] of instance.output.childIds) {
      const childInstance = this.nodeInstanceManager.get(childId);
      if (!childInstance) {
        continue;
      }

      if (!childInstance.state.dirty && !childInstance.state.hasDirtyDescendants) {
        continue;
      }

      if (childInstance instanceof BlockNodeInstance) {
        this.renderNode(
          childId,
          { [childInstance.identity.type]: childInstance.input ?? {} } as AbstractBlock,
          { parentId: instance.identity.id, contextId },
        );
      } else {
        const effectiveContextId = this.resolveEffectiveContextId(childInstance, contextId);
        childInstance.state.hasDirtyDescendants = false;
        this.walkExistingChildren(childInstance, effectiveContextId);
      }
    }
  }

  /**
   * Determine the effective context ID for a node's children.
   * If the node has a registered context scope, use the node's own
   * ID — otherwise fall back to the parent's context ID.
   */
  private resolveEffectiveContextId(instance: NodeInstance, fallbackContextId: string): string {
    if (this.nodeInstanceManager.hasContext(instance.identity.id)) {
      return instance.identity.id;
    }
    return fallbackContextId;
  }

  private handleSuspension(instance: NodeInstance, signal: BlockSuspendSignal): void {
    if (instance.state.suspended) {
      // skip, otherwise we will queue another task
      return;
    }

    instance.state.suspended = true;

    const { promise } = signal;
    if (!promise) {
      // No promise — re-render is expected to come from zone
      // invalidation (e.g. useObservable's setState). No zone
      // task needed.
      return;
    }

    // Observe the rejection synchronously: the zone task below only attaches its
    // `await` on a later turn, so an already-rejected suspension promise would
    // otherwise be momentarily unhandled and trip Node's unhandledRejection
    // warning. This no-op handler claims it now; the zone task still receives
    // the rejection via its own `await`.
    promise.catch(() => {});

    instance.runtime.zone.run(async () => {
      try {
        await promise;
      } catch (rejection) {
        // A suspension outlives its instance: `zone.dispose()` aborts the
        // controller but cannot stop an `await` already in flight, so by the
        // time this settles the node may have been disposed — by a retry
        // remount, or by a parent whose children changed. Recording against the
        // dead instance would credit the error to a node id a live, healthy
        // instance now owns, inflating `errorCount` with no node to clear it.
        if (!this.isLiveInstance(instance)) {
          return;
        }
        this.handleError(instance, rejection as Error);
      }
      if (this.isLiveInstance(instance)) {
        instance.state.suspended = false;
      }
    });
  }

  /** Whether `instance` is still the instance registered at its node id. */
  private isLiveInstance(instance: NodeInstance): boolean {
    return this.nodeInstanceManager.get(instance.identity.id) === instance;
  }

  /**
   * Returns documents that can contain the node's source pointer. For the node
   * and each ancestor, this includes the frame document, documents loaded via
   * `@block/use` or `@expr/use`, and template files loaded via
   * `@block/use_lazy` or `@expr/use_lazy`. Ancestors are included because an
   * embedded `@block/frame` replaces the runtime and template registry of its
   * rendered nodes, while those nodes remain authored in the document that
   * contains the `@block/frame`.
   *
   * A base ⊕ overlay merged document (the rendered frame/page or a template
   * source loaded through `@block/use` or `@block/use_lazy`) expands to its
   * constituent files via {@link SourceLocatableDocument.sourceDocuments}, so
   * a fragment resolves to the file that authored it.
   */
  private resolveSourceDocuments(instance: NodeInstance): SourceLocatableDocument[] {
    const documents = new Set<SourceLocatableDocument>();
    for (
      let current: NodeInstance | undefined = instance;
      current !== undefined;
      current =
        current.identity.parentId === null
          ? undefined
          : this.nodeInstanceManager.get(current.identity.parentId)
    ) {
      const runtime = peekContext(current.runtime.context, FrameRuntimeContext);
      if (!runtime) {
        continue;
      }
      const registry = peekContext(current.runtime.context, TemplateRegistryContext);
      for (const document of [
        ...runtime.frame.document.sourceDocuments(),
        ...[
          ...runtime.frame.contextDocuments,
          ...(registry ? extendedTemplateDocuments(TemplateRegistry.from(registry)) : []),
        ].flatMap((entry) => entry.document.sourceDocuments()),
      ]) {
        documents.add(document);
      }
    }
    return [...documents];
  }

  /**
   * Walk up the runtime parent chain until we find a node whose `node`/`input`
   * resolves to a source pointer (an authored fragment), returning that pointer
   * together with the document that owns it. Each node is looked up in every
   * document the starting node or its ancestors can be authored in (see
   * {@link resolveSourceDocuments}), so blocks loaded from template files
   * resolve to their source files even when reducers reconstruct wrappers.
   * `getPointer` handles both wrapper and props-identity matches, so reducers
   * that reconstruct `{ [type]: value }` (e.g. `useWithBlock` or
   * `@block/column` delegating to `@block/stack`)
   * still resolve — the walk finds the nearest authored ancestor.
   */
  private resolveBlockPointer(
    instance: NodeInstance,
  ): { document: SourceLocatableDocument; pointer: string; instance: NodeInstance } | null {
    const documents = this.resolveSourceDocuments(instance);
    let current: NodeInstance | undefined = instance;
    while (current) {
      for (const document of documents) {
        const pointer =
          ((current.node && document.getPointer(current.node)) ||
            (current.input && document.getPointer(current.input))) ??
          undefined;

        if (pointer !== undefined) {
          return { document, pointer, instance: current };
        }
      }

      const parentId = current.identity.parentId;
      if (parentId === null) {
        return null;
      }
      current = this.nodeInstanceManager.get(parentId);
    }
    return null;
  }

  /**
   * Resolve the offending `@expr/...` fragment — its owning document and pointer
   * — by walking the error tree: down each `Error`'s `cause` and across an
   * `AggregateError`'s `errors`. Returns the first (shallowest) expression found
   * in any of `documents` (the frame, context, and lazy template documents,
   * including those of ancestors; see {@link resolveSourceDocuments}), so an
   * expression authored in a template file resolves to that file rather than
   * falling back to the block.
   * Descending into `AggregateError.errors` matters for blocks that batch
   * several values through `useAsyncValue` (e.g. `@block/table`): the real
   * {@link ExpressionError} is wrapped inside the aggregate, so without this the
   * pointer falls back to the coarse enclosing block.
   */
  private resolveExpressionPointer(
    caught: unknown,
    documents: readonly SourceLocatableDocument[],
  ): { document: SourceLocatableDocument; pointer: string } | null {
    if (documents.length === 0) {
      return null;
    }
    const queue: unknown[] = [caught];
    const visited = new Set<unknown>();
    while (queue.length > 0) {
      const current = queue.shift();
      // Guard against a cyclic error graph (an error reachable from itself via
      // `cause`/`errors`) so reporting never hangs.
      if (current !== null && typeof current === 'object') {
        if (visited.has(current)) {
          continue;
        }
        visited.add(current);
      }
      if (ExpressionError.is(current)) {
        for (const document of documents) {
          const pointer = document.getPointer(current.expression);
          if (pointer !== undefined) {
            return { document, pointer };
          }
        }
      }
      if (current instanceof AggregateError) {
        for (const inner of current.errors) {
          queue.push(inner);
        }
      }
      if (current instanceof Error && current.cause != null) {
        queue.push(current.cause);
      }
    }
    return null;
  }

  /**
   * Build a {@link RuntimeError} for an error originating outside the
   * engine's reducer pipeline (e.g. caught by a React error boundary
   * during render of a snapshot node). Resolves the source pointer so
   * the formatted message includes the originating block snippet.
   *
   * Does not mutate engine state — this is purely a reporting helper.
   */
  buildRuntimeError(nodeId: string, caught: Error): RuntimeError | null {
    const instance = this.nodeInstanceManager.get(nodeId);
    if (!instance) {
      return null;
    }
    const { document, pointer } = this.resolveErrorSource(instance, caught);
    const error = new RuntimeError({
      document,
      node: instance.node,
      pointer,
      cause: caught,
      readablePath: this.nodeInstanceManager.readableId(nodeId),
    });
    // Errors from outside the reducer pipeline (React render boundaries)
    // never pass through recordNodeError, so this is their telemetry path.
    // Once per catch — the boundary renders an error state instead of
    // re-throwing, so there is no episode loop to gate.
    this.recordErrorTelemetry(error, nodeId, document);
    return error;
  }

  /**
   * The document + pointer whose snippet best describes `caught` at `instance`:
   * the offending `@expr/...` fragment when the error carries one, otherwise the
   * nearest authored block (walking ancestors and template sources). Shared by
   * the two error-recording paths.
   */
  private resolveErrorSource(
    instance: NodeInstance,
    caught: unknown,
  ): { document: SourceLocatableDocument | undefined; pointer: string | null } {
    const expressionRef = this.resolveExpressionPointer(
      caught,
      this.resolveSourceDocuments(instance),
    );
    if (expressionRef) {
      return { document: expressionRef.document, pointer: expressionRef.pointer };
    }
    const blockRef = this.resolveBlockPointer(instance);
    return { document: blockRef?.document, pointer: blockRef?.pointer ?? null };
  }

  /**
   * Resolve a node's authored source pointer by id: the location of the block
   * that produced it, in its frame, context, or lazy template document. Used to
   * report *which* node is stuck when a render never settles. The report names
   * the panel rather than an opaque internal node id. Returns null for an
   * unknown node or one with no mapped
   * source (a synthetic element, or a node outside any frame document).
   */
  getNodePointer(nodeId: string): string | null {
    const instance = this.nodeInstanceManager.get(nodeId);
    if (!instance) {
      return null;
    }
    return this.resolveBlockPointer(instance)?.pointer ?? null;
  }

  /**
   * The authored source location — `{ path, line }` — of the block that
   * produced node `nodeId`, or `undefined` when it can't be resolved (unknown
   * node, or a synthetic node outside any frame document). Walks ancestors and
   * frame, context, and lazy template documents via {@link resolveBlockPointer},
   * so a block reached through `@block/use` or `@block/use_lazy` resolves to its
   * template file. A reconstructed-props delegator (e.g. `@block/column` →
   * `@block/stack`) resolves to the authored ancestor. Powers inspect mode's
   * "open in editor".
   */
  getNodeSourceLocation(nodeId: string): NodeSourceLocation | undefined {
    const instance = this.nodeInstanceManager.get(nodeId);
    if (!instance) {
      return undefined;
    }
    const resolved = this.resolveBlockPointer(instance);
    if (!resolved) {
      return undefined;
    }
    return this.toSourceLocation(resolved);
  }

  /** The `{ path, line }` of an already-resolved block pointer. */
  private toSourceLocation(resolved: {
    document: SourceLocatableDocument;
    pointer: string;
  }): NodeSourceLocation {
    const line = resolved.document.getLocation(resolved.pointer)?.line;
    const snippet = resolved.document.formatSnippet(resolved.pointer) ?? undefined;
    return {
      path: resolved.document.path,
      ...(line !== undefined && { line }),
      ...(snippet !== undefined && {
        snippet,
        // Authored source documents are JSON today; the `.sql` branch is
        // forward-looking for a SQL-authored document kind that doesn't exist in
        // the pipeline yet (every `SourceLocatableDocument` is JSON-backed).
        language: resolved.document.path.endsWith('.sql') ? 'sql' : 'json',
      }),
    };
  }

  /**
   * Capture a rendered node's authored fragment together with the context
   * its subtree depends on — the raw material for "copy an inspectable".
   *
   * Resolves the node to its nearest authored block (the same walk that
   * powers {@link getNodeSourceLocation}), deep-clones that fragment, and
   * aggregates the subtree's {@link ContextReadLedger}s into a classified
   * read list: keys declared inside the fragment are `internal`
   * (self-contained), keys declared above it are `external` crossing edges
   * a standalone copy must materialize. External reads of the reserved
   * ambient slots surface as `frame` / `timerange` / `filters`.
   *
   * Returns `null` for an unknown node or one with no authored source
   * (a synthetic element outside any frame document).
   */
  captureNode(nodeId: string): NodeCapture | null {
    const instance = this.nodeInstanceManager.get(nodeId);
    if (!instance) {
      return null;
    }
    const resolved = this.resolveBlockPointer(instance);
    if (!resolved) {
      return null;
    }
    const fragmentSource = resolved.document.getFragment(resolved.pointer);
    if (!isBlock(fragmentSource)) {
      return null;
    }

    const collected = collectNodeCaptureReads({
      root: resolved.instance,
      getInstance: (id) => this.nodeInstanceManager.get(id),
      nodeIdOfContext: (context) => this.nodeInstanceManager.nodeIdOfContext(context),
    });
    const registry = peekContext(resolved.instance.runtime.context, TemplateRegistryContext);
    const localTemplates = collectLocalTemplates(
      [fragmentSource, ...collected.reads.map((read) => read.expression)],
      registry === undefined ? undefined : TemplateRegistry.from(registry),
    );

    return {
      nodeId,
      source: this.toSourceLocation(resolved),
      fragment: structuredClone(fragmentSource),
      ...collected,
      localTemplates,
    };
  }

  private handleError(instance: NodeInstance, caught: Error): void {
    // Run useEffect cleanups so leaked subscriptions (e.g. useObservable)
    // stop invalidating the zone after the reducer bailed out. Element
    // instances share their parent block's runtime — only block runtimes
    // own hooks. The node then goes quiet, so the only things that can wake
    // it are a props change and {@link resetErroredNodes}.
    if (instance instanceof BlockNodeInstance) {
      instance.runtime.hooks.reset();
    }
    this.recordNodeError(instance, caught);
  }

  /**
   * Error path for failures during `applyResolution` (id validation,
   * normalize_children). The reducer cycle ran to completion, so its
   * useEffect/useObservable registrations stay live — resetting them
   * would tear down the just-created child Context and other
   * legitimate effects.
   */
  private handleApplyError(instance: NodeInstance, caught: Error): void {
    this.recordNodeError(instance, caught);
  }

  private recordNodeError(instance: NodeInstance, caught: Error): void {
    const { document, pointer } = this.resolveErrorSource(instance, caught);
    // Report against the authored block, not the synthetic node its deferred
    // work runs in: an author who wrote `@block/stat` must not be shown
    // `@block/(deferred)` or a `…/0/0` path for the same failure.
    const reported = this.reportingInstance(instance);

    const error = new RuntimeError({
      document,
      node: reported.node,
      pointer,
      cause: caught,
      readablePath: this.nodeInstanceManager.readableId(reported.identity.id),
    });

    instance.state.error = error;
    instance.state.version++;
    if (!this.erroredNodeIds.has(instance.identity.id)) {
      this.errorCount++;
      this.recordErrorTelemetry(error, instance.identity.id, document);
    }
    this.erroredNodeIds.add(instance.identity.id);

    if (this.onError) {
      this.onError(error);
    }
  }

  /**
   * Emit a node error to the OTel Logs API. Reducer errors arrive gated
   * on the transition into the errored state (`erroredNodeIds`), so a
   * node that keeps failing across render cycles emits once per errored
   * episode — `clearErrors` (new root via `render()`) re-arms it.
   * Aborts are cancellation, not failure, and are never emitted.
   *
   * Deliberately a SECOND record for failures a `withActiveSpan` already
   * logged (e.g. a query error): that record is span-scoped and carries
   * the stack; this one is node-scoped and carries the source location —
   * consumers join them via the span's node attribution.
   */
  private recordErrorTelemetry(
    error: RuntimeError,
    nodeId: string,
    document: SourceLocatableDocument | undefined,
  ): void {
    if (hasAbortCause(error)) {
      return;
    }
    const cause = error.cause instanceof Error ? error.cause : error;
    recordException(error, METER_SCOPE_FRAMES, {
      // The RuntimeError's message carries the source snippet, but its
      // type and stack point at the engine; substitute the root cause's.
      'exception.type': cause.name,
      'exception.stacktrace': cause.stack ?? '',
      [ATTR_NOEMATA_NODE_ID]: nodeId,
      [ATTR_NOEMATA_NODE_PATH]: error.readablePath,
      ...(document && { [ATTR_NOEMATA_SOURCE_PATH]: document.path }),
      ...(error.pointer && { [ATTR_NOEMATA_SOURCE_POINTER]: error.pointer }),
    });
  }

  /**
   * Returns the nearest authored ancestor for error reporting. Deferred nodes
   * and `@block/action` nodes report failures against the block that created
   * them.
   */
  private reportingInstance(instance: NodeInstance): NodeInstance {
    let current = instance;
    while (current.identity.type === BLOCK_DEFERRED || current.identity.type === BLOCK_ACTION) {
      const parentId = current.identity.parentId;
      const parent = parentId === null ? undefined : this.nodeInstanceManager.get(parentId);
      if (!parent) {
        return current;
      }
      // Step past the boundary element the thunk was emitted inside, too.
      current = parent instanceof ElementNodeInstance ? this.blockAncestor(parent) : parent;
    }
    return current;
  }

  /** The nearest block ancestor of an element node, or the element itself. */
  private blockAncestor(instance: NodeInstance): NodeInstance {
    let current: NodeInstance = instance;
    while (current instanceof ElementNodeInstance && current.identity.parentId !== null) {
      const parent = this.nodeInstanceManager.get(current.identity.parentId);
      if (!parent) {
        break;
      }
      current = parent;
    }
    return current;
  }

  private onNodeDisposed(nodeId: string): void {
    this.snapshotBuilder.removeNode(nodeId);
    this.clearNodeError(nodeId);
  }

  private clearErrors(): void {
    for (const nodeId of [...this.erroredNodeIds]) {
      const instance = this.nodeInstanceManager.get(nodeId);
      if (instance) {
        instance.state.error = null;
        this.markNodeDirty(instance);
      }
      this.clearNodeError(nodeId);
    }
  }
}
