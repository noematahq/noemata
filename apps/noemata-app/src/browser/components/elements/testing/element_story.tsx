import { useRouter, type AnyRouter } from '@tanstack/react-router';
import { useEffect, useMemo } from 'react';
import type { FrameResolver, PageRuntime } from '@noemata/frames/shared/db/frame_resolver.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createSeededEngine } from '@noemata/frames/shared/blocks/nodes/testing/seed_root_frame_runtime.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { RuntimeRenderer } from '../renderer/runtime_renderer.tsx';
import { blockRegistry, expressionRegistry, componentRegistry } from '../frame_registries.ts';
import { StoryRouter } from './story_router.tsx';

interface ElementStoryProps {
  block: Block;
  /** Custom frame runtime for stories that exercise query construction. */
  frameRuntime?: PageRuntime;
  /**
   * Custom frame resolver, for stories whose block loads other frames by id or
   * reads the workspace (`@block/frame`, `@block/workflows`). Defaults to one
   * that answers every id with `frameRuntime`.
   */
  frameResolver?: FrameResolver;
  /**
   * Enables the height-reservation system (off by default in stories). Pass a
   * stable id to exercise skeleton/empty/stale height-preservation across
   * transitions; reservations persist to localStorage keyed by this id.
   */
  frameId?: string | null;
}

/**
 * Storybook utility component that renders a block definition through the
 * full runtime pipeline: Engine → Snapshot → RuntimeRenderer → Components.
 *
 * Registries are module-level singletons (in `frame_registries.ts`); the
 * Engine is created per-mount so each story gets its own state, but shares
 * the cached registries — no repeated Suspense pauses after first load.
 *
 * Link and tab elements read the route's search params, so the block renders
 * under a router. A story that needs a specific URL wraps `ElementStory` in
 * its own `StoryRouter`; otherwise `ElementStory` mounts one at `/`.
 *
 * @example
 * ```tsx
 * <ElementStory block={{ '@block/text': 'Hello world' }} />
 * ```
 */
export function ElementStory({
  block,
  frameRuntime,
  frameResolver,
  frameId = null,
}: ElementStoryProps) {
  const engine = useMemo(() => {
    const runtime = frameRuntime ?? createMockFrameRuntime();
    return createSeededEngine(
      runtime,
      {
        reducer: blockRegistry,
        compiler: expressionRegistry,
      },
      {
        ...(frameResolver !== undefined && { frameResolver }),
        onError(err) {
          // eslint-disable-next-line no-console
          console.error(err);
        },
      },
    );
  }, [frameRuntime, frameResolver]);

  useEffect(() => {
    engine.render(block);
  }, [engine, block]);

  useEffect(() => {
    return () => {
      engine.dispose();
    };
  }, [engine]);

  // `useRouter` is typed as always returning a router; it returns `null` outside a `RouterProvider`.
  const ambientRouter = useRouter({ warn: false }) as AnyRouter | null;

  const rendered = (
    <RuntimeRenderer engine={engine} registry={componentRegistry} frameId={frameId} />
  );

  return ambientRouter === null ? <StoryRouter pathname="/">{rendered}</StoryRouter> : rendered;
}
