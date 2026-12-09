import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { RootFrame } from '@noemata/frames/shared/blocks/runtime/db_runtime_context.ts';
import type { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';
import type { Registry } from '@noemata/frames/shared/blocks/runtime/registry.ts';
import type { AnyComponent } from '@noemata/frames/browser/components/component.ts';
import { ComponentRenderContext } from '@noemata/frames/browser/renderer/component_render_context.tsx';
import { useEngineSnapshot } from '@noemata/frames/browser/renderer/use_engine_snapshot.ts';
import { DrawerCascade } from '../drawer/drawer_cascade.tsx';
import { ComponentElementSlot } from './component_element_slot.tsx';
import { useReservations, useWidthBucket } from './use_reservations.ts';

/**
 * Top-level renderer. Receives an {@link Engine} and a component
 * {@link Registry}, subscribes to engine render completions, and
 * renders the root `SnapshotNode` through {@link ComponentElementSlot}.
 *
 * The engine must have been initialized and `engine.render(root)` called
 * before or after mounting this component.
 *
 * When `frameId` is provided, suspended slots reserve their persisted
 * height (keyed by stable node id) so late-resolving data doesn't shift the
 * layout; on each settle the rendered heights are re-measured and saved.
 *
 * `onLoadingChange` reports whether any query/block in the tree is currently
 * loading or refetching, so an ancestor (e.g. the frame's top bar) can show a
 * loading indicator.
 *
 * `onStableChange` reports the stricter condition below — the render stream has
 * fallen quiet, no component holds a render hold (see `useRenderHold`), and
 * the committed DOM is final. That is what an out-of-process observer
 * (`noemata screenshot`) must wait for; `onLoadingChange` flips false while
 * content is still resolving.
 */
export function RuntimeRenderer({
  engine,
  registry,
  frameId = null,
  framePath = null,
  root = null,
  onLoadingChange,
  onStableChange,
}: {
  engine: Engine;
  registry: Registry<AnyComponent>;
  frameId?: string | null;
  framePath?: string | null;
  /** The route and page the render shows, recorded on its `frame.render` spans. */
  root?: RootFrame | null;
  onLoadingChange?: (loading: boolean) => void;
  onStableChange?: (stable: boolean) => void;
}) {
  const { snapshot, stable, holdStable } = useEngineSnapshot(engine, frameId, framePath, root);

  // Surface the engine's aggregate loading state to the caller, and reset it to
  // `false` on unmount so a stale indicator never lingers after navigating away.
  const loading = snapshot?.loading ?? false;
  useEffect(() => {
    onLoadingChange?.(loading);
  }, [loading, onLoadingChange]);
  useEffect(() => {
    return () => onLoadingChange?.(false);
  }, [onLoadingChange]);
  const rootRef = useRef<HTMLDivElement>(null);
  // Same contract as `onLoadingChange`: report the current value, and reset on
  // unmount so an observer never reads a stale `true` for a tree that has gone.
  useEffect(() => {
    onStableChange?.(stable);
  }, [stable, onStableChange]);
  useEffect(() => {
    return () => onStableChange?.(false);
  }, [onStableChange]);
  // Bucket reservations by the frame's own width (changes when a side panel
  // opens/closes), not the viewport — see `useReservations`.
  const containerWidth = useContainerWidth(rootRef);
  const reservations = useReservations(frameId, containerWidth);
  const widthBucket = useWidthBucket(containerWidth);

  // Measure rendered heights once the engine has stopped re-rendering. We key
  // off `stable` (not `snapshot.settled`): `settled` fires at the start of the
  // post-settle re-render/commit tail — content keeps resolving for a few more
  // emissions — whereas `stable` flips true only after the render stream falls
  // quiet, so the committed DOM is final and a single measurement suffices.
  // The frame's width can change after it settles (on a cold load, the app
  // shell finishes its layout after the frame). Measure again when the width
  // bucket changes, so the next load at that width finds its heights.
  useEffect(() => {
    if (!stable) {
      return;
    }
    reservations.recordFromDom(rootRef.current);
  }, [stable, reservations, widthBucket]);

  const contextValue = useMemo(
    () => ({
      engine,
      registry,
      frameId,
      reservations: { get: reservations.get },
      stable,
      holdStable,
    }),
    [engine, registry, frameId, reservations, stable, holdStable],
  );

  return (
    <ComponentRenderContext.Provider value={contextValue}>
      {/* display:contents keeps this wrapper layout-neutral while giving the
          settle handler a root to scope `[data-reserve-id]` measurement. */}
      <div ref={rootRef} style={{ display: 'contents' }}>
        <DrawerCascade>
          {snapshot?.root ? <ComponentElementSlot node={snapshot.root} /> : null}
        </DrawerCascade>
      </div>
    </ComponentRenderContext.Provider>
  );
}

/**
 * Track the width of the box the renderer is laid out into. `rootRef` is a
 * `display:contents` wrapper (no box of its own), so we observe its parent —
 * the element that actually constrains the frame and shrinks when a side panel
 * opens. Measured in a layout effect so the width is known before paint.
 */
function useContainerWidth(rootRef: RefObject<HTMLDivElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = rootRef.current?.parentElement;
    if (!box) {
      return;
    }
    const update = () => {
      const next = Math.round(box.getBoundingClientRect().width);
      setWidth((prev) => (prev === next ? prev : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, [rootRef]);
  return width;
}
