import { useMemo } from 'react';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { fileIdOrPath } from '@noemata/frames-store/get_frame_paths.ts';
import type { RootFrame } from '@noemata/frames/shared/blocks/runtime/db_runtime_context.ts';
import type { FrameRuntimeRoute } from '@noemata/frames/shared/db/frame_runtime_route.ts';

/** The facts of a resolved route's page instance that name a render's root. */
export interface RootRouteView {
  route: FrameRuntimeRoute;
  local: boolean;
  /** The page id of the route's workspace page, or `null` for a frame-served route. */
  pageId: string | null;
}

/**
 * Returns the route and page shown by a route render. A page override has no
 * workspace page id.
 */
export function pageRenderRoot(view: RootRouteView, overridden: boolean): RootFrame {
  return {
    route: view.route,
    pageId: overridden ? null : view.pageId,
    local: view.local,
  };
}

/**
 * Returns the nearest frame route on the Markdown file's chain and the file's
 * page id. The route is `null` when the chain has no frame.
 */
export function markdownRenderRoot(
  view: Pick<RootRouteView, 'route' | 'local'> | null,
  filePath: string,
): RootFrame {
  return {
    route: view?.route ?? null,
    pageId: fileIdOrPath(filePath),
    local: view?.local ?? isLocalPath(filePath),
  };
}

/**
 * Returns a notebook's page id without a route. A cell that names a frame
 * supplies only the query frame; an unsaved draft has no page id.
 */
export function notebookRenderRoot(documentPath: string | null, local: boolean): RootFrame {
  return {
    route: null,
    pageId: documentPath === null ? null : fileIdOrPath(documentPath),
    local,
  };
}

/**
 * Returns `root`, reusing the previous object when its values are equal so the
 * engine is not rebuilt for an unchanged root. A caller passes `null` while
 * its route has not resolved and gets `null` back.
 */
export function useRenderRoot<R extends RootFrame | null>(root: R): R {
  const key = root === null ? null : JSON.stringify(root);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` covers every field of `root`
  return useMemo(() => root, [key]);
}
