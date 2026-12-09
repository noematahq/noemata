import React, { use, useContext, useMemo } from 'react';
import type {
  SnapshotNode,
  SnapshotChildren,
} from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import type { AnyComponent } from '@noemata/frames/browser/components/component.ts';
import { useComponentRenderContext } from '@noemata/frames/browser/renderer/use_component_render_context.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { HeldSuspense } from './held_suspense.tsx';
import { SlotErrorBoundary } from './slot_error_boundary.tsx';
import { BlockErrorState } from './states/block_error_state.tsx';
import { BlockErrorOverlay } from './states/block_error_overlay.tsx';
import { BlockLoadingOverlay } from './states/block_loading_overlay.tsx';
import { BlockSkeleton } from './states/block_skeleton.tsx';
import { StaleFrame } from './states/stale_frame.tsx';
import { useRevalidationDelay } from './states/revalidation_delay.ts';
import { resolveBlockSkeletonVariant } from './states/block_skeleton_registry.ts';
import { isReservable } from './reservable.ts';
import {
  BoundarySkeletonHeightContext,
  type BoundarySkeletonHeight,
} from './boundary_skeleton_height.ts';

/**
 * Recursive element renderer. Given a `SnapshotNode`, resolves it to one of the
 * block lifecycle states and renders accordingly. The snapshot preserves the
 * last resolved `props` alongside a `suspended` / `error` flag on a refetch
 * (see `SnapshotBuilder`), which lets this distinguish a **first load** (no
 * prior content) from a **refetch** (content to keep) — the core of the
 * stale-first model:
 *
 * - **error + no prior content** → {@link BlockErrorState} replaces the slot.
 * - **error + prior content** → keep the stale render under a
 *   {@link BlockErrorOverlay} (via {@link StaleFrame}).
 * - **suspended + no prior content** (first load) → a block-shaped
 *   {@link BlockSkeleton}.
 * - **suspended + prior content** (refetch) → keep the stale render, and call
 *   the refetch out with a {@link BlockLoadingOverlay} (via {@link StaleFrame})
 *   once {@link useRevalidationDelay} says it has run long enough to be worth
 *   saying. A quick one passes without a trace.
 * - **resolved** → the component, which renders its own empty state when its
 *   data is empty.
 *
 * Resolved content and both stale-while-revalidating states render through
 * the same always-mounted {@link StaleFrame}, so flipping between them never
 * remounts the content subtree — only the frame's style and overlay change.
 *
 * An `@element/inspectable` wraps DEFERRED work (a `DeferredNode`) that the
 * engine resolves in a node of its own, so the boundary is an ANCESTOR of that
 * work: it renders through every state above, with its child showing the error
 * card or the skeleton.
 *
 * Each resolved slot is wrapped in its own error boundary and Suspense
 * boundary, so lazy-loaded children suspend independently and component errors
 * are isolated. A slot waiting for its component code takes a render hold, so
 * the renderer doesn't report `stable` before the component renders.
 * Reservable nodes (see {@link isReservable}) are wrapped so the renderer
 * measures their settled height and, on the next load, holds a `min-height`
 * (keyed by node id) — keeping the slot from collapsing.
 *
 * An inspect boundary records its settled height. On the next load, the
 * boundary's direct child's first-load skeleton uses that height through
 * {@link BoundarySkeletonHeightContext}.
 */
export function ComponentElementSlot({ node }: { node: SnapshotNode }) {
  const { reservations, stable } = useComponentRenderContext();
  const boundary = useContext(BoundarySkeletonHeightContext);

  // Only reservable nodes recall a height — height-filling nodes (table, plot,
  // …) must stay unreserved so their `height:100%` resolves against whatever
  // definite-height container they sit in.
  //
  // Apply the reserved height only while the frame is pre-settle: it holds a
  // container's footprint through first-load and progressive child resolution,
  // then releases at `stable` so the slot sits at its true content height. This
  // keeps a stale reservation from getting stuck on now-live content when the
  // layout later changes width (e.g. a side panel closes) without a reload.
  const reservable = isReservable(node.type);
  const reserved = reservable && !stable ? reservations.get(node.id) : undefined;
  const childBoundary = useBoundarySkeletonHeight(node, reservations, stable);

  // A refetch keeps the previous resolved props on the node; a first load has
  // none (`props` is `SnapshotProps | null`). This single bit drives
  // keep-vs-replace for both error and loading.
  const hasStale = node.props !== null;

  // Gate the whole revalidation affordance, not just the scrim's paint: the
  // scrim needs a box, and mounting that box is itself a layout event (see
  // `StaleFrame`). Both halves go up on this one decision, so a refetch that
  // resolves inside the delay leaves the slot untouched.
  const revalidating = useRevalidationDelay(node.suspended === true && hasStale);

  // The inspect boundary is the one element that declares its own fill, so
  // thread it through; every other element leaves it `undefined` and StaleFrame
  // assumes filling, which is the safe direction to be wrong in.
  const staleFill =
    node.type === '@element/inspectable'
      ? ((node.props as { fill?: boolean } | null)?.fill ?? false)
      : undefined;

  if (node.error) {
    if (hasStale) {
      return (
        <StaleFrame fill={staleFill} overlay={<BlockErrorOverlay message={node.error.message} />}>
          {renderResolvedContent(node, reservable, reserved, childBoundary)}
        </StaleFrame>
      );
    }
    return (
      <BlockErrorState
        type={fromExternalVariant(node.error.node!).type}
        message={node.error.message}
        onClick={() => {
          // eslint-disable-next-line no-console
          console.error(node.error);
        }}
      />
    );
  }

  if (node.suspended) {
    if (hasStale) {
      return (
        <StaleFrame fill={staleFill} overlay={revalidating ? <BlockLoadingOverlay /> : null}>
          {renderResolvedContent(node, reservable, reserved, childBoundary)}
        </StaleFrame>
      );
    }
    // First load: a block-shaped skeleton, sized to the persisted reservation
    // (its own, or the enclosing boundary's) when known so it doesn't collapse
    // the slot or jump when data lands.
    return (
      <BlockSkeleton
        variant={resolveBlockSkeletonVariant(node.type)}
        minHeight={reserved ?? (boundary?.childId === node.id ? boundary.height : undefined)}
      />
    );
  }

  if (!hasStale) {
    return null;
  }

  // Resolved content renders through the same (inactive) StaleFrame element,
  // so a later suspend/error only changes the frame's style and overlay —
  // never the tree structure. A structural change here would remount the
  // content subtree, flashing e.g. a freshly-measuring plot on every refetch.
  return (
    <StaleFrame fill={staleFill} overlay={null}>
      {renderResolvedContent(node, reservable, reserved, childBoundary)}
    </StaleFrame>
  );
}

/**
 * Returns an inspect boundary's direct child id and skeleton height, or `null`
 * when the node is not an inspect boundary or no height is known. Before the
 * frame settles, the height comes from a previous measurement when available;
 * otherwise it comes from the producer's declaration.
 */
function useBoundarySkeletonHeight(
  node: SnapshotNode,
  reservations: { get(id: string): number | undefined },
  stable: boolean,
): BoundarySkeletonHeight | null {
  const props =
    node.type === '@element/inspectable'
      ? (node.props as { children?: unknown; height?: number } | null)
      : null;
  const child = props?.children;
  const childId = isSnapshotNode(child) ? child.id : null;
  const recorded = childId === null || stable ? undefined : reservations.get(node.id);
  const height = recorded ?? props?.height;
  return useMemo(
    () => (childId === null || height === undefined ? null : { childId, height }),
    [childId, height],
  );
}

/**
 * Render a node's resolved component subtree, wrapped in its per-slot error +
 * Suspense boundaries. Reservable nodes get an invisible `[data-reserve-id]`
 * measurement wrapper holding the reserved `min-height`; a plain div (not Box)
 * keeps it off Chakra's per-render style pipeline. Shared by the resolved path
 * and the stale-while-revalidating paths — the content is identical, only the
 * overlay differs.
 */
function renderResolvedContent(
  node: SnapshotNode,
  reservable: boolean,
  reserved: number | undefined,
  boundary: BoundarySkeletonHeight | null,
) {
  const slot = (
    <SlotErrorBoundary node={node}>
      <HeldSuspense>
        <ComponentElementSlotInner node={node} />
      </HeldSuspense>
    </SlotErrorBoundary>
  );
  // Keep the provider mounted as its value changes to avoid remounting the
  // inspect boundary's subtree.
  const content =
    node.type === '@element/inspectable' ? (
      <BoundarySkeletonHeightContext.Provider value={boundary}>
        {slot}
      </BoundarySkeletonHeightContext.Provider>
    ) : (
      slot
    );

  if (reservable) {
    return (
      <div
        data-reserve-id={node.id}
        style={reserved !== undefined ? { minHeight: `${reserved}px` } : undefined}
      >
        {content}
      </div>
    );
  }
  return content;
}

function ComponentElementSlotInner({ node }: { node: SnapshotNode }) {
  const { registry } = useComponentRenderContext();

  const processedProps = useMemo(() => {
    if (!node.props) {
      return null;
    }
    // Inspect boundaries get their engine node id injected — the handle
    // their click actions resolve through (`Engine.getNodeSourceLocation`,
    // `Engine.captureNode`). It is the SnapshotNode's own `id`; injecting it
    // here keeps the snapshot free of self-references.
    const inject = node.type === '@element/inspectable' ? { nodeId: node.id } : null;
    if (!('children' in node.props) || node.props.children === undefined) {
      return inject ? { ...node.props, ...inject } : node.props;
    }
    const { children, ...rest } = node.props;
    return { ...rest, ...inject, children: renderSnapshotChildren(children) };
  }, [node.props, node.type, node.id]);

  if (!processedProps) {
    return null;
  }

  // React reports a component that suspends through `use()` and later renders without calling it.
  const ResolvedComponent: AnyComponent = use(registry.getAsync(node.type));

  return React.createElement(
    ResolvedComponent as React.ComponentType<Record<string, unknown>>,
    processedProps,
  );
}

/**
 * Pre-render `SnapshotChildren` into React elements, preserving the
 * structural shape:
 *
 * - `SnapshotNode`        → `React.ReactElement`
 * - `SnapshotNode[]`      → `React.ReactElement[]`
 * - `Record<string, ...>` → `Record<string, React.ReactElement>`
 * - `null`                → `null`
 */
function renderSnapshotChildren(children: SnapshotChildren): unknown {
  if (children === null || children === undefined) {
    return null;
  }

  if (Array.isArray(children)) {
    // Key by the stable node id (not the array index) so a reordered/keyed
    // list reuses DOM + reserved heights by identity, not by position.
    return children.map((child, i) => (
      <ComponentElementSlot key={isSnapshotNode(child) ? child.id : i} node={child} />
    ));
  }

  if (isSnapshotNode(children)) {
    return <ComponentElementSlot node={children} />;
  }

  return Object.fromEntries(
    Object.entries(children as Record<string, unknown>).map(([key, value]) => [
      key,
      renderSnapshotValue(key, value),
    ]),
  );
}

function renderSnapshotValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }

  if (Array.isArray(value)) {
    return value.map((item, i) => renderSnapshotValue(`${key}/${i}`, item));
  }

  if (isSnapshotNode(value)) {
    return <ComponentElementSlot key={value.id} node={value} />;
  }

  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        renderSnapshotValue(`${key}/${k}`, v),
      ]),
    );
  }

  return value;
}

function isSnapshotNode(value: unknown): value is SnapshotNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'type' in value &&
    'props' in value
  );
}
