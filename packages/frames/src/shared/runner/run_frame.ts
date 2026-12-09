import { of } from 'rxjs';
import {
  TelemetryCapture,
  isTelemetryRecording,
  registerTelemetryCapture,
} from '@noemata/telemetry';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { routeRenderExtend } from '../blocks/nodes/route_render_extend.ts';
import { pageOf } from '../document/route_document.ts';
import { encodeFrameIdSegments } from '../store/frame_id.ts';
import { resolveFrameLinkTarget } from '../store/link_target.ts';
import type { RootFrame } from '../blocks/runtime/db_runtime_context.ts';
import { seedRootFrame } from '../blocks/nodes/seed_root_frame_runtime.ts';
import { buildFrameRunTelemetry } from '../debug/build_frame_run_telemetry.ts';
import type { FrameRunTelemetry } from '../debug/frame_run_telemetry.ts';
import { createBlockRegistry } from '../blocks/registry/create_block_registry.ts';
import {
  createExpressionRegistry,
  LAZY_EXPRESSION_TYPES,
} from '../blocks/registry/create_expression_registry.ts';
import { preloadFrameModules } from '../blocks/registry/preload_frame_modules.ts';
import { emptyUsedTypes, type UsedFragmentTypes } from '../document/fragment_types.ts';
import {
  collectUsedTypes,
  mergeUsedTypes,
  renderUsedTypes,
} from '../document/used_fragment_types.ts';
import {
  ActivationRegistry,
  seedActivationRegistry,
} from '../blocks/runtime/activation_registry.ts';
import { Engine } from '../blocks/runtime/engine.ts';
import type { RuntimeError } from '../blocks/runtime/engine_errors.ts';
import type { ExpressionInstanceClass } from '../blocks/runtime/expressions/expression_instance.ts';
import type { Reducer } from '../blocks/runtime/reducer.ts';
import type { Registry } from '../blocks/runtime/registry.ts';
import type { Snapshot, SnapshotNode } from '../blocks/runtime/snapshot.ts';
import { createMemoryStateEnvironment } from '../blocks/runtime/state/memory_state_environment.ts';
import { seedStateEnvironment } from '../blocks/runtime/state/seed_state_environment.ts';
import { seedTimerangeRounding } from '../blocks/runtime/timerange_rounding.ts';
import type { StateEnvironment } from '../blocks/runtime/state/state_environment.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { CommandRunner } from '../commands/command_runner.ts';
import { PageRenderHost } from '../store/page_render_host.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { captureUnhandledErrors } from './unhandled_error_capture.ts';
import { waitForSettled } from './wait_for_settled.ts';
import { walkActivations, type ActivationOutcome } from './walk_activations.ts';

/** Default wall-clock budget before a render is declared stuck. */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface RunFrameOptions {
  /** Store the frame (and any it composes) is resolved through. */
  frameStore: FrameStore;
  /** Backend the frame's queries execute against. */
  dbEngine: DBEngine;
  /**
   * Route with raw static segments, e.g. `services/{ServiceName}` with
   * `params`, or `@claude_code/tools`. A printed frame id goes
   * through `resolveRunTarget` first (`RunTarget.renderRouteId`).
   */
  routeId: string;
  /** Resolved route params (column → value) for the root `@block/frame`. */
  params?: FrameRouteParams;
  /**
   * Page content to render with the route's view and parameters. Defaults to
   * the route's page.
   */
  page?: Block;
  /**
   * Whether `frameStore` carries a page override for the route, as for
   * `noemata run --page`. A render of an override page, or of {@link page},
   * records no page id.
   */
  pageOverride?: boolean;
  /**
   * URL / localStorage state the frame renders against. Defaults to an empty
   * in-memory environment (frames fall back to their declared defaults).
   */
  stateEnvironment?: StateEnvironment;
  /**
   * Block + expression registries. Defaults to fresh registries; pass shared
   * ones to amortize lazy module loading across many frames.
   */
  registries?: { reducer: Registry<Reducer>; compiler: Registry<ExpressionInstanceClass> };
  /** Wall-clock budget before the render is reported unsettled. */
  timeoutMs?: number;
  /** Runs `@expr/command`. `null` in frame tests, which render frames to check them and run no commands. */
  commands: CommandRunner | null;
  /**
   * Whether to open each trigger's surface once after the page settles: the
   * drawer a table row, waffle cell, timeline event or caption, graph vertex,
   * button or checkbox embeds. Each opens for the block's first datum, settles,
   * and closes before the next. Frame tests enable it; `noemata run` renders
   * the page as loaded and does not.
   */
  triggers: boolean;
  /**
   * Whether queries expand their window to the bucket grid, as the app does
   * unless the user disables time range rounding. See `expandToBucketGrid`.
   */
  roundTimerange: boolean;
}

export interface RunFrameResult {
  /** Whether the frame reached a fixpoint (settled engine, no in-flight queries). */
  settled: boolean;
  /** Runtime errors surfaced through the engine's error boundary, in arrival order. */
  errors: RuntimeError[];
  /**
   * Errors that escaped the engine's `onError` boundary: RxJS unhandled errors
   * and unhandled rejections raised during the render. Each open render captures
   * every such error because the process-wide handlers cannot identify which
   * render raised it.
   */
  unhandledErrors: unknown[];
  /** Still-suspended nodes (`id (type)`) when the frame did not settle. */
  pendingNodes: string[];
  /**
   * What each opened trigger surface reported, in the order opened. Empty when
   * {@link RunFrameOptions.triggers} is false or the page did not settle.
   */
  activations: ActivationOutcome[];
  /** The final render-tree snapshot, taken before any trigger surface opened. */
  snapshot: Snapshot;
  /**
   * The run's telemetry — queries and errors joined onto the frame's
   * inspectable tree, the same structure the debug panel renders. Retention is
   * attached for the duration of this call and detached after, so it holds this
   * run's telemetry and nothing else, whatever else the process is doing.
   *
   * Empty when {@link telemetryRecording} is false.
   */
  telemetry: FrameRunTelemetry;
  /**
   * Whether telemetry was actually being recorded during the run.
   *
   * When false, {@link telemetry} is empty because nothing was retained — not
   * because nothing happened. A caller that reads conclusions out of it ("no
   * queries ran", "nothing failed") must say so rather than report a confident
   * nothing.
   */
  telemetryRecording: boolean;
}

/**
 * Renders a frame against a live backend and returns its snapshot, errors,
 * pending nodes, and telemetry. The render stops when the engine settles or
 * `timeoutMs` elapses. Renders may overlap. Each render captures every
 * unhandled error raised while it is running because the process-wide handlers
 * cannot identify which render raised an error.
 */
export async function runFrame(options: RunFrameOptions): Promise<RunFrameResult> {
  const {
    frameStore,
    dbEngine,
    routeId,
    params = {},
    stateEnvironment = createMemoryStateEnvironment(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  const registries = options.registries ?? {
    reducer: createBlockRegistry(),
    compiler: createExpressionRegistry(),
  };

  // The host of this render. It is disposed after the block engine, when the function returns.
  using host = new PageRenderHost(frameStore, dbEngine, options.commands);

  const errors: RuntimeError[] = [];
  const engine = new Engine({
    registries,
    frameResolver: host,
    onError: (error) => {
      errors.push(error);
    },
  });
  seedStateEnvironment(engine.getRootContext(), stateEnvironment);
  seedTimerangeRounding(engine.getRootContext(), of(options.roundTimerange));
  const activationRegistry = options.triggers ? new ActivationRegistry() : null;
  if (activationRegistry) {
    seedActivationRegistry(engine.getRootContext(), activationRegistry);
  }

  // A handled node error (e.g. a query whose `from` resolves to a non-table)
  // can ride alongside a *duplicate* unhandled rxjs error from the multicast
  // query pipeline, which rxjs would otherwise rethrow asynchronously and crash
  // the process. Capture those for the render window purely so a single bad
  // frame is not fatal — they do not gate settle (the engine's own error
  // boundary does that). Released in `finally`.
  const unhandledErrors: unknown[] = [];
  const releaseUnhandledErrors = captureUnhandledErrors((error) => {
    unhandledErrors.push(error);
  });

  // Retention scoped to this call: a capture of our own, attached to the
  // registered providers only while the render is in flight. Isolation is
  // structural — no clearing, no assumption that this is the only run in the
  // process, and no wall-clock window to mismatch the spans' monotonic clock.
  const capture = new TelemetryCapture();
  const detachCapture = registerTelemetryCapture(capture);

  try {
    using route = await buildRouteRender(host, routeId, params, {
      page: options.page,
      pageOverride: options.pageOverride ?? false,
    });
    // A module loaded during the render suspends its node and re-runs its
    // reducers. Compilers emit core expressions that no document authors, so
    // every core compiler loads too. A failed load is reported again by the
    // node that needs it.
    await Promise.all([
      preloadFrameModules(route.usedTypes, { ...registries, component: null }),
      registries.compiler.preload(
        registries.compiler.types().filter((type) => !LAZY_EXPRESSION_TYPES.has(type)),
      ),
    ]).catch(() => {});
    seedRootFrame(engine, route.rootFrame);
    engine.render(route.root, { extend: route.extend });
    const settled = await waitForSettled(engine, timeoutMs);
    const snapshot = engine.buildSnapshot();
    // The page's own errors, before any surface opens; an activation's errors
    // belong to its outcome.
    const pageErrors = errors.slice();
    // A page that did not settle is already over budget, so its surfaces stay closed.
    const activations =
      activationRegistry && settled
        ? await walkActivations({
            engine,
            registry: activationRegistry,
            errors,
            timeoutMs,
            pendingNodes: () => collectPendingNodes(engine, engine.buildSnapshot().root),
          })
        : [];
    return {
      settled,
      errors: pageErrors,
      unhandledErrors,
      activations,
      snapshot,
      telemetryRecording: isTelemetryRecording(),
      pendingNodes: settled ? [] : collectPendingNodes(engine, snapshot.root),
      telemetry: buildFrameRunTelemetry({
        root: snapshot.root,
        readableNodeId: (nodeId) => engine.readableNodeId(nodeId),
        resolveSource: (nodeId) => engine.getNodeSourceLocation(nodeId),
        spans: capture.getSpans(),
        logs: capture.getLogs(),
      }),
    };
  } finally {
    detachCapture();
    engine.dispose();
    // Keep the rxjs handler installed until queued `onUnhandledError` callbacks run.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    releaseUnhandledErrors();
  }
}

/**
 * Builds the root block, route context, and root frame used to render a page
 * or section, and the fragment types the render uses. The result holds a
 * lease on the route's runtime, whose page instance can be the root frame;
 * disposing the result releases the lease.
 */
async function buildRouteRender(
  renderHost: PageRenderHost,
  routeId: string,
  params: FrameRouteParams,
  { page, pageOverride }: { page: Block | undefined; pageOverride: boolean },
): Promise<
  Disposable & {
    root: AbstractBlock;
    extend: ContextExtend;
    rootFrame: RootFrame;
    usedTypes: UsedFragmentTypes;
  }
> {
  // A route has its `{Name}` segments substituted from `params` before it
  // names a route, exactly as `@block/frame` will substitute them below.
  const target = resolveFrameLinkTarget(routeId, params);
  const { host, section } = await renderHost.store.resolveRouteDescent(
    encodeFrameIdSegments(target.segments),
  );
  const lease = await renderHost.resolve(host.frameId, target.query);
  const { runtime } = lease;
  return {
    [Symbol.dispose]: () => lease[Symbol.dispose](),
    // Includes the override page and the root `@block/frame` built below.
    usedTypes: mergeUsedTypes([
      renderUsedTypes(runtime.frame.document, runtime.frame.contextDocuments),
      ...(page === undefined ? [] : [collectUsedTypes(page)]),
      { ...emptyUsedTypes(), blocks: new Set(['@block/frame']) },
    ]),
    // An overriding page is not the workspace page of the route, so the root
    // names the route without a page id. Otherwise the root is the page instance.
    rootFrame:
      page !== undefined || pageOverride
        ? { route: runtime.frame.route, pageId: null, local: runtime.frame.local }
        : runtime.frame,
    root: block('@block/frame', {
      // The page's *route* id, so `@block/frame` substitutes and passes the
      // leftovers on as query params exactly as it does for a route naming a
      // whole page. What a concrete `routeId` already bound wins over what the
      // caller supplied, matching how `resolveView` binds a concrete route.
      route: host.matchedPath,
      params: { ...params, ...host.params },
      block: normalizePageContent(page ?? pageOf(runtime.frame.document)),
    }) as AbstractBlock,
    extend: routeRenderExtend({
      section,
      // Resolved before the render, so the route being shown is known exactly.
      frameId: section?.frameId ?? host.frameId,
    }),
  };
}

/**
 * Collect still-suspended nodes from the snapshot tree, labelled by their
 * authored source pointer (`/page/… (type)`) when the engine can resolve one,
 * falling back to the internal node id for synthetic nodes. Naming the panel,
 * not `$/0/0/…`, is what makes a "did not settle" report actionable.
 */
function collectPendingNodes(engine: Engine, root: SnapshotNode | null): string[] {
  const pending: string[] = [];
  walkSnapshot(root, (node) => {
    if (node.suspended) {
      const pointer = engine.getNodePointer(node.id);
      pending.push(`${pointer ?? engine.readableNodeId(node.id)} (${node.type})`);
    }
  });
  // The snapshot only covers the user root's subtree, while `settled` weighs
  // every live node. A cold load that times out while the internal
  // `@block/context` wrapper is still resolving has no snapshot root at all, so
  // fall back to the engine's own view rather than report "did not settle" with
  // nothing to act on.
  return pending.length > 0 ? pending : engine.suspendedNodeLabels();
}

/** Depth-first walk of the snapshot tree; child nodes nest under `props.children`. */
function walkSnapshot(root: SnapshotNode | null, visit: (node: SnapshotNode) => void): void {
  if (!root) {
    return;
  }
  visit(root);
  collectChildNodes(root.props?.children, (child) => walkSnapshot(child, visit));
}

function collectChildNodes(value: unknown, onNode: (node: SnapshotNode) => void): void {
  if (value === null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectChildNodes(item, onNode);
    }
    return;
  }
  if (isSnapshotNode(value)) {
    onNode(value);
    return;
  }
  for (const nested of Object.values(value)) {
    collectChildNodes(nested, onNode);
  }
}

function isSnapshotNode(value: object): value is SnapshotNode {
  return (
    typeof (value as SnapshotNode).id === 'string' &&
    typeof (value as SnapshotNode).type === 'string' &&
    'props' in value
  );
}
