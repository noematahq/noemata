import { useEffect, useState } from 'react';
import type {
  FrameStore,
  ResolvedBreadcrumb,
  ResolvedFrameView,
  RouteSectionLevel,
} from '@noemata/frames/shared/store/frame_store.ts';
import { preloadFrameModules } from '@noemata/frames/shared/blocks/registry/preload_frame_modules.ts';
import { frameModuleRegistries } from '../../components/elements/frame_registries.ts';
import { useRouteRevision } from '../../workspace/use_route_revision.ts';

/**
 * Frame id of the workspace home frame, rendered at the frames root
 * (`/@frames`, empty splat). Its file is `@frames/index.frame.json`.
 */
export const INDEX_FRAME_ID = 'index';

/**
 * The part of the store's resolved frame view that the route renders: the page
 * instance of the leaf, its raw (un-substituted) title and its ancestors.
 */
type ResolvedView = Pick<ResolvedFrameView, 'page' | 'title' | 'breadcrumbs'>;

/** The source file backing a view: its workspace path and raw contents. */
interface ViewFile {
  /** Workspace path of the file (e.g. `@frames/services/index.frame.json`). */
  path: string;
  /** Raw file contents. */
  contents: string;
}

/**
 * What the chrome names: the section being shown, or the page itself when it
 * renders alone.
 *
 * Distinct from the {@link ResolvedView} that renders, which is always the page
 * — the frame the engine mounts and keeps mounted while the reader moves
 * between its sections. Its `params` are the leaf's too, since a section binds
 * none of its own.
 */
interface ResolvedRouteLeaf {
  /** Frame id of the route being shown. */
  frameId: string;
  /** Route of that route. */
  routeId: string;
  /** Raw (un-substituted) title, for rendering with the view's params. */
  title: string;
}

/**
 * Project a resolved page and the section of it being shown onto what the
 * chrome names, and the crumb trail above it: the page's own ancestors, plus
 * the page itself once a section is what the reader is looking at.
 *
 * The chrome names the route the *path* names, so a page at its own URL is
 * named after the page even though its `routes.default` fills the outlet — the
 * trail, the top bar's link and the recents entry then all agree with the
 * address bar.
 */
function toRouteLeaf(
  view: ResolvedView,
  section: RouteSectionLevel | null,
): { leaf: ResolvedRouteLeaf; breadcrumbs: ResolvedBreadcrumb[] } {
  const { route, params } = view.page;
  if (section === null || !section.fromPath) {
    return {
      leaf: { frameId: route.frameId, routeId: route.routeId, title: view.title },
      breadcrumbs: view.breadcrumbs,
    };
  }
  return {
    leaf: {
      frameId: section.frameId,
      routeId: section.matchedPath,
      title: section.title,
    },
    breadcrumbs: [
      ...view.breadcrumbs,
      {
        frameId: route.frameId,
        params,
        title: view.title,
        rendersPage: true,
      },
    ],
  };
}

/**
 * Outcome of resolving a route path: still `loading`, an `error`, or `ready`.
 * A `ready` result is one of three `type`s — a `frame` (frame- or page-served,
 * not distinguished), a `markdown` document, or the `home` stub. Every
 * non-loading variant carries the `routePath` it was resolved for so the view
 * can be discarded as stale the moment the route points elsewhere (see
 * {@link useFrameView}); `frame` and `markdown` also carry the `revisionId`
 * their HMR is tracked under and the `file` behind them. An `error` for a path
 * that matched a route carries that route's `revisionId`, so fixing the frame
 * re-resolves the route in place.
 *
 * `frame` always has a `view`; `markdown` may render bare (`view: null`) when no
 * frame surrounds it. The nearest frame is carried whole (not just its ids) so a
 * file reuses its breadcrumbs and avoids re-deriving the view.
 */
export type FrameViewState =
  | { status: 'loading' }
  | { status: 'error'; routePath: string; error: Error; revisionId: string | null }
  | ({ status: 'ready'; routePath: string } & ReadyContent);

/**
 * The content of a `ready` state. `revisionId` is the leaf route the
 * store tracks the (multi-file) dependency set under — the HMR key, distinct
 * from `routePath` (the concrete instance) and from `file.path` (a single leaf
 * file, which can't stand in for it).
 */
type ReadyContent =
  | { type: 'home' }
  | {
      type: 'frame';
      revisionId: string;
      /** The page the engine mounts. */
      view: ResolvedView;
      /** The section filling that page's outlet, or `null` when it renders alone. */
      section: RouteSectionLevel | null;
      /** The route being shown — the section when there is one, else the page. */
      leaf: ResolvedRouteLeaf;
      /** The page's ancestors, plus the page itself when a section is showing. */
      breadcrumbs: ResolvedBreadcrumb[];
      file: ViewFile;
    }
  | { type: 'markdown'; revisionId: string; view: ResolvedView | null; file: ViewFile };

const LOADING: FrameViewState = { status: 'loading' };

/**
 * Resolves a route path to its renderable view, tracking
 * loading/error/home outcomes. A resolved frame stays visible while the next
 * route resolves so its renderer can reconcile in place. The home stub has no
 * renderer to preserve, so leaving home reports `loading` and shows the page's
 * loading indicator. Re-resolves of the same route path (e.g. a timerange
 * change) keep the current view visible.
 *
 * Re-resolves whenever the route behind this route path changes (a document it
 * renders, a frame it references, or a templates file it pulls in), via that
 * route's revision, so an edited frame hot-reloads in place while unrelated
 * edits are ignored.
 */
export function useFrameView(
  frameStore: FrameStore,
  routePath: string,
  isRoot: boolean,
  searchParams: Record<string, string>,
): FrameViewState {
  const [state, setState] = useState<FrameViewState>(LOADING);
  // Watch the *route* currently displayed (known once resolved), so an edit to
  // a document it renders — or to a frame/templates file it depends on —
  // re-resolves. A markdown document watches its own route the same way, so
  // editing the `.md` (or an ancestor frame) hot-reloads it. The home stub has
  // no route to watch.
  const revisionId =
    state.status === 'error'
      ? (state.revisionId ?? undefined)
      : state.status === 'ready' && state.type !== 'home'
        ? state.revisionId
        : undefined;
  const revision = useRouteRevision(frameStore, revisionId);

  useEffect(() => {
    let cancelled = false;

    async function resolve(): Promise<FrameViewState> {
      // At the root, fall back to the home stub when the workspace has no
      // `@frames/index.frame.json` rather than surfacing a "not found" error.
      if (isRoot && !frameStore.hasDocument(INDEX_FRAME_ID)) {
        return { status: 'ready', routePath, type: 'home' };
      }

      // The store owns the frame-vs-file dispatch: a `.md` path resolves to a
      // file (with best-effort frame context), anything else to a frame/page
      // view.
      const resolved = await frameStore.resolveRenderable(routePath, searchParams);

      if (resolved.kind === 'file') {
        return {
          status: 'ready',
          routePath,
          type: 'markdown',
          revisionId: resolved.matchedPath,
          view: resolved.context,
          file: { path: resolved.path, contents: resolved.text },
        };
      }

      // Warm the frame's lazily-loaded block/expression/component modules
      // before first paint so the render doesn't jump as code-split chunks
      // arrive. `usedTypes` spans the frame and the template files it pulls
      // in. Best-effort: a failed warm must not block the frame — each slot
      // still Suspense-loads (and surfaces its own error) on render.
      await preloadFrameModules(resolved.usedTypes, frameModuleRegistries).catch(() => {});

      // The parsed base file of the document retains its raw source, so the
      // file behind the frame/page comes for free — no second read. A section
      // is authored in its page's document, so that holds for a section too:
      // one file backs the whole route, and one revision covers editing any
      // part of it.
      const { document } = resolved.page;
      return {
        status: 'ready',
        routePath,
        type: 'frame',
        revisionId: resolved.matchedPath,
        view: resolved,
        section: resolved.section,
        ...toRouteLeaf(resolved, resolved.section),
        file: { path: document.path, contents: document.sources[0].getSourceText() },
      };
    }

    resolve().then(
      (next) => {
        if (!cancelled) {
          setState(next);
        }
      },
      (err: unknown) => {
        // A route that matched keeps its revision, so the fix re-resolves it.
        const match = frameStore.matchRoutePath(routePath);
        if (!cancelled) {
          // Surface the full error (message + stack) to the console — the
          // rendered error card only shows `.message`, which for a bundled
          // dependency failure (e.g. a schema validator throwing deep in
          // `@cfworker/json-schema`) is a cryptic minified line with no stack.
          // eslint-disable-next-line no-console
          console.error(`[FrameDetailPage] Failed to resolve route "${routePath}":`, err);
          setState({
            status: 'error',
            routePath,
            error: err instanceof Error ? err : new Error(String(err)),
            revisionId: match?.matchedPath ?? null,
          });
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [frameStore, routePath, isRoot, searchParams, revision]);

  // `revision` is watched only to re-run the resolve effect above (refreshing
  // the page's own chrome — title, breadcrumbs — when this frame's definition
  // is edited); it is deliberately not returned. The rendered `@block/frame`
  // re-resolves *itself* in place on a revision tick (via
  // `FrameResolver.revision$`), so the engine must NOT be keyed on it — that
  // would remount and flash the whole view on every edit.
  //
  // Stale-first: while the next route resolves, keep reporting a rendered
  // document rather than dropping to `LOADING`. The loading branch renders a
  // different tree, so reporting it mid-navigation unmounts the renderer and
  // disposes the engine — and every route that shares a layout with the next
  // one (a tab move between two children of one frame) would rebuild the whole
  // page and re-run the layout's queries. The home stub owns no renderer, so it
  // can yield to the loading indicator as soon as navigation starts.
  if (
    state.status === 'loading' ||
    (state.status === 'ready' && state.type === 'home' && state.routePath !== routePath)
  ) {
    return LOADING;
  }
  return state;
}
