import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { FrameResolver } from '../../db/frame_resolver.ts';
import type { FrameRuntime } from '../../db/frame_runtime.ts';
import type { FrameRuntimeRoute } from '../../db/frame_runtime_route.ts';
import { createContextKey, type ContextKeyLike } from './context/context_key.ts';
import type { ReadableContext } from './context/readable_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import { useContext } from './hooks/use_context.ts';
import { useMemo } from './hooks/use_memo.ts';
import { useObservable } from './hooks/use_observable.ts';

/**
 * Context key for the frame runtime. A plain string key
 * (`'_frameRuntime'`) so `@block/frame` can inject it via a
 * `@block/context` extend map (as an `@expr/literal`), the same way
 * `_timerange` / `_filter` are injected. Read by `useFrameRuntime()`
 * and by expression instances (`@expr/query`, `@expr/autocomplete`).
 */
export const FRAME_RUNTIME_KEY = '_frameRuntime';
/** @alias */
export const FrameRuntimeContext: ContextKeyLike<FrameRuntime> = FRAME_RUNTIME_KEY;

/**
 * Context key for the deployment settings of a resource evaluation, or `null`
 * when the store's files have no settings file. A render or workflow run reads
 * them from its frame runtime's route invocation instead. Read by
 * `@expr/from_settings`.
 */
export const DeploymentSettingsContext = createContextKey<DeploymentSettings | null>(
  'DeploymentSettings',
);

/**
 * The route and document shown by a rendered tree.
 *
 * `FrameInstanceNode` extends this interface, so a CLI render of a route's own
 * page and a workflow run seed their instance node and build no record. The
 * app's page host passes a record that it keeps while the three values are
 * equal, because a new page instance at each resolution of the route would
 * rebuild the block engine. A render that shows another page than its route's
 * builds a record in every host: a page override, a Markdown file over the
 * nearest frame on its chain, or a notebook.
 */
export interface RootFrame {
  /** The route the render shows; `null` for a notebook and a workflow without a view. */
  readonly route: FrameRuntimeRoute | null;
  /**
   * Document id of the page or Markdown file the render shows. `null` when the
   * render shows no workspace page: a frame-served route, a workflow run, or a
   * page passed to `noemata run --page` or `noemata screenshot --page`.
   */
  readonly pageId: string | null;
  /** Whether a file in a local directory serves the root route. */
  readonly local: boolean;
}

/** Names `root` in an error message: its frame id, else its page id. */
export function describeRootFrame(root: RootFrame): string | undefined {
  return root.route?.frameId ?? root.pageId ?? undefined;
}

/**
 * The route and page identity of the rendered tree. The host of a render or a
 * run seeds it on the engine root: the app's block renderer, `runFrame` and a
 * workflow run. Frame blocks inherit the root while `_frameRuntime` resolves to
 * the nearest frame, and a frame reference fails without a seeded root.
 * `@expr/query` records the root route and page with the query frame's identity.
 */
export const ROOT_FRAME_KEY = '_rootFrame';
/** @alias */
export const RootFrameContext: ContextKeyLike<RootFrame> = ROOT_FRAME_KEY;

/**
 * Context key for the {@link FrameResolver}. Seeded at the engine root;
 * read by `@block/frame` to load the frame it renders. Identity-based
 * (engine-level, never injected via an extend map).
 */
export const FrameResolverContext = createContextKey<FrameResolver>('FrameResolver');

export function useFrameRuntime() {
  return useAsyncValue(useContext(FrameRuntimeContext));
}

/** Returns the frame runtime provided by `context`. */
export function useFrameRuntimeOf(context: ReadableContext): FrameRuntime {
  return useAsyncValue(
    useObservable(useMemo(() => context.value$(FrameRuntimeContext), [context])),
  );
}

export function useFrameResolver() {
  return useAsyncValue(useContext(FrameResolverContext));
}
