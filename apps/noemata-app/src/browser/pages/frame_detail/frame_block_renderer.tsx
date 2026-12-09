import { Suspense, useContext, useEffect, useReducer } from 'react';
import { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';
import {
  seedRootFrame,
  seedRootFrameRuntime,
} from '@noemata/frames/shared/blocks/nodes/seed_root_frame_runtime.ts';
import type { RootFrame } from '@noemata/frames/shared/blocks/runtime/db_runtime_context.ts';
import { seedViewportRendering } from '@noemata/frames/shared/blocks/runtime/viewport_rendering.ts';
import { seedNotifications } from '@noemata/frames/shared/blocks/runtime/notifications.ts';
import { seedTimerangeRounding } from '@noemata/frames/shared/blocks/runtime/timerange_rounding.ts';
import { seedTimerangeClock } from '@noemata/frames/shared/blocks/runtime/timerange_clock.ts';
import type { FrameResolver } from '@noemata/frames/shared/db/frame_resolver.ts';
import type { FrameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import { cacheSetting$, TIMERANGE_ROUNDING_SETTING } from '../../cache/cache_settings.ts';
import { TimerangeClockContext } from '../../components/timerange_clock/timerange_clock_context.ts';
import { RuntimeRenderer } from '../../components/elements/renderer/runtime_renderer.tsx';
import { useRegisterRuntime } from '../../components/runtime_registry/use_register_runtime.ts';
import { toaster } from '../../ui/toaster_instance.ts';
import {
  blockRegistry,
  componentRegistry,
  expressionRegistry,
} from '../../components/elements/frame_registries.ts';

/**
 * Renders a frame's block tree via the Engine + RuntimeRenderer pipeline.
 *
 * The engine lifecycle is keyed on the frame identity (`frameId` +
 * `frameResolver`), NOT the root block instance. Param/tab/timerange changes
 * rebuild the root block but must not tear the engine down — they reconcile
 * in place via the render effect, which calls `engine.render(block, { extend })`.
 * The engine itself only re-resolves dirty nodes (shallow prop compare), so a
 * param change updates the affected subtree without remounting everything.
 *
 * A route showing a section passes the *page's* `frameId`, so moving
 * between that page's sections keeps the engine — and therefore every query the
 * page's own panels are running.
 *
 * The engine is created and disposed inside a single `useEffect` to handle
 * React StrictMode's double-mount cycle correctly. It is stored via
 * `useReducer` so the React compiler can statically verify that no refs are
 * accessed during render.
 */
export function FrameBlockRenderer({
  block,
  extend,
  frameResolver,
  frameId,
  framePath,
  rootRuntime,
  root,
  runtimeId,
  onLoadingChange,
  onStableChange,
  fallback,
}: {
  block: Block;
  /**
   * Context entries published with the render — what the host knows about this
   * render rather than about any block in it, today the section of the page
   * being shown. They ride on the engine's own root wrapper, so supplying them
   * shifts no node id in the tree.
   */
  extend?: ContextExtend;
  frameResolver: FrameResolver;
  /** Null for a frame-less root (e.g. an `.md` file with no frame in its chain). */
  frameId: string | null;
  /** Frame document path for the `frame.render` span's `noemata.source.path`. */
  framePath?: string | null;
  /**
   * Seeds a frame runtime on the engine root for a frame-less render — an `.md`
   * notebook with no frame in its chain, where cells still need a runtime to run
   * queries. Omit when a `@block/frame` in the tree provides one per-subtree.
   */
  rootRuntime?: FrameRuntime;
  /**
   * Route and page recorded on the engine root and its `frame.render` spans.
   * Keep the object stable; changing its reference rebuilds the engine.
   */
  root: RootFrame;
  /**
   * Registers this renderer's engine under this name in the {@link RuntimeRegistry}
   * while mounted, so surfaces outside the tree can reach it. Omit to render
   * without registering (e.g. a Storybook story, or a runtime that hasn't claimed
   * a name yet).
   */
  runtimeId?: string;
  /** Reports whether any query/block in the tree is loading or refetching. */
  onLoadingChange?: (loading: boolean) => void;
  /**
   * Reports when the render stream has fallen quiet and the committed DOM is
   * final — the condition `noemata screenshot` waits on before capturing.
   */
  onStableChange?: (stable: boolean) => void;
  /**
   * Rendered while the tree below suspends. The boundary sits *below* the
   * engine: wrapped from outside, a lazily-loaded element component that
   * suspends would unmount the host that owns the engine and dispose it.
   */
  fallback?: React.ReactNode;
}) {
  // Hosts without the app provider, such as Storybook stories, resolve
  // relative bounds against the current time for each evaluation.
  const timerangeClock = useContext(TimerangeClockContext);
  const [engine, dispatch] = useReducer(
    (_prev: Engine | null, action: { engine: Engine | null }) => action.engine,
    null,
  );

  useEffect(() => {
    const instance = new Engine({
      registries: {
        reducer: blockRegistry,
        compiler: expressionRegistry,
      },
      frameResolver,
      onError: (error) => {
        // eslint-disable-next-line no-console
        console.error(error.message, error.cause);
      },
    });

    // This host mounts the element components, so `@block/lazy` has something
    // to report intersection and may defer its children.
    seedViewportRendering(instance.getRootContext());
    seedNotifications(instance.getRootContext(), (notification) => {
      toaster.create({
        type: notification.level,
        title: 'Action failed',
        description: notification.message,
      });
    });
    seedTimerangeRounding(instance.getRootContext(), cacheSetting$(TIMERANGE_ROUNDING_SETTING));
    if (timerangeClock) {
      seedTimerangeClock(instance.getRootContext(), timerangeClock);
    }

    if (rootRuntime) {
      seedRootFrameRuntime(instance, rootRuntime, root);
    } else {
      seedRootFrame(instance, root);
    }

    dispatch({ engine: instance });

    return () => {
      instance.dispose();
      dispatch({ engine: null });
    };
  }, [frameResolver, frameId, rootRuntime, root, timerangeClock]);

  // Feed the current root block into the engine. Runs on first mount (once the
  // engine exists) and whenever the block changes — the engine reconciles
  // partial updates internally, so this never remounts the tree.
  useEffect(() => {
    if (engine) {
      engine.render(block, { extend });
    }
  }, [engine, block, extend]);

  // Publish the live engine as a named runtime while it exists; the hook no-ops
  // without a `runtimeId` or a surrounding provider, and unregisters on dispose.
  useRegisterRuntime(runtimeId, engine);

  if (!engine) {
    return null;
  }

  return (
    <Suspense fallback={fallback ?? null}>
      <RuntimeRenderer
        engine={engine}
        registry={componentRegistry}
        frameId={frameId}
        framePath={framePath}
        root={root}
        onLoadingChange={onLoadingChange}
        onStableChange={onStableChange}
      />
    </Suspense>
  );
}
