import { isFileOfKind } from '@noemata/frames-store/file_kinds.ts';
import { pathToDocumentId, pathToRouteLocation } from '@noemata/frames-store/get_frame_paths.ts';
import type { FrameStore, RenderedRoute } from '../store/frame_store.ts';

/** The route to render, and the document that supplies its page. */
export interface RunTarget {
  /** Routable id as given, e.g. `services/checkout` or `@claude_code/tools`. */
  routeId: string;
  /**
   * Route that {@link params} complete into the rendered route, with raw
   * static segments, for `runFrame` and render URLs: the matched route's id for
   * a resolved target, and {@link routeId} otherwise. A printed frame
   * id such as `svc/default%2Cotel_traces` becomes `svc/{Name}` here.
   */
  renderRouteId: string;
  /** Workspace path of the document the route renders — a `*.frame.json` or `*.page.json`. */
  documentPath: string;
  /**
   * Params the route itself binds — non-empty only for a concrete instance
   * id (`services/checkout` against `services/{ServiceName}`). The caller seeds
   * these as supplied params so a value the route already fixes is not sampled
   * from live data.
   */
  params: Record<string, string>;
  /**
   * Workspace path of the frame supplying the view — the same path as
   * {@link documentPath} for a frame-served route, the borrowed ancestor for a
   * page-served one. `null` when the route has no frame to render against.
   */
  viewSourcePath: string | null;
}

export interface ResolveRunTargetOptions {
  /** A route, or a path to a frame/page file. */
  target: string;
  store: FrameStore;
  /**
   * The workspace paths a path input could mean, or `null` when the input is
   * not a path. See {@link isDocumentPath}. The CLI resolves a relative path
   * against the project directory and the current directory; a host without a
   * file system returns the input itself.
   */
  workspacePaths: (input: string) => string[] | null;
  /**
   * The section keys a page override declares. `store` holds the workspace
   * without the override, so its pages do not declare these.
   */
  overrideSections: ReadonlySet<string>;
}

/**
 * Whether `input` carries a frame or page extension. Only such inputs are
 * paths, so a route containing dots is never mistaken for a file.
 */
export function isDocumentPath(input: string): boolean {
  return isFileOfKind(input, 'frame') || isFileOfKind(input, 'page');
}

/**
 * Resolves a route or workspace path to the route and document used to
 * render it. Supports concrete and pattern routes, page sections, and
 * `<folder>/index` when an index file serves `<folder>`. A concrete route
 * returns its bound params. If the route cannot resolve, returns the input
 * document with no view source so the caller can report document errors.
 */
export async function resolveRunTarget(options: ResolveRunTargetOptions): Promise<RunTarget> {
  const { target, store, workspacePaths, overrideSections } = options;

  let routeId = target;
  let inputDocumentPath: string | null = null;
  const candidates = workspacePaths(target);
  if (candidates !== null) {
    const tree = store.getFrameTree();
    const inputPath = candidates.find((candidate) => tree.entries.has(candidate));
    if (inputPath === undefined) {
      throw new Error(`No frame or page at ${candidates.map((c) => `"${c}"`).join(' or ')}.`);
    }
    // A document at its own path serves the route its document id names.
    routeId = pathToDocumentId(inputPath);
    inputDocumentPath = inputPath;
  }

  let rendered = await store.resolveRenderedRoute(routeId);
  if (rendered === null && inputDocumentPath === null) {
    const fallback =
      (await resolveOverrideSection(store, routeId, overrideSections)) ??
      (await resolveIndexSpelling(store, routeId));
    if (fallback !== null) {
      ({ routeId, rendered } = fallback);
    }
  }
  // A route conflict can make a document ID resolve to a sibling's dynamic
  // route. Keep the requested document so the static gate reports its conflict.
  const onItsOwnRoute =
    inputDocumentPath === null ||
    rendered?.documentPath === inputDocumentPath ||
    rendered?.viewSourcePath === inputDocumentPath;
  if (rendered === null || !onItsOwnRoute) {
    if (inputDocumentPath !== null) {
      return {
        routeId,
        renderRouteId: routeId,
        documentPath: inputDocumentPath,
        params: {},
        viewSourcePath: null,
      };
    }
    throw new Error(
      `No frame or page with id "${target}". Pass a route (services/checkout) or a workspace path (@frames/services/checkout.frame.json).`,
    );
  }
  return {
    routeId,
    renderRouteId: rendered.routeId,
    documentPath: rendered.documentPath,
    params: rendered.params,
    viewSourcePath: rendered.viewSourcePath,
  };
}

/**
 * Resolves a section declared by the page override to its rendered document.
 * Returns `null` when the section is absent or its parent is itself a section.
 */
async function resolveOverrideSection(
  store: FrameStore,
  target: string,
  overrideSections: ReadonlySet<string>,
): Promise<{ routeId: string; rendered: RenderedRoute } | null> {
  const separator = target.lastIndexOf('/');
  if (separator === -1 || !overrideSections.has(target.slice(separator + 1))) {
    return null;
  }
  const host = target.slice(0, separator);
  if (store.matchRoutePath(host)?.section !== null) {
    return null;
  }
  const rendered = await store.resolveRenderedRoute(host);
  return rendered === null
    ? null
    : {
        routeId: target,
        rendered: { ...rendered, routeId: `${rendered.routeId}/${target.slice(separator + 1)}` },
      };
}

const INDEX_SEGMENT = '/index';

/**
 * Resolves `<folder>/index` to `<folder>` when an index file serves that route.
 * Returns `null` when the target is not an index spelling or the route is not
 * served by an index file.
 */
async function resolveIndexSpelling(
  store: FrameStore,
  target: string,
): Promise<{ routeId: string; rendered: RenderedRoute } | null> {
  if (!target.endsWith(INDEX_SEGMENT)) {
    return null;
  }
  const routeId = target.slice(0, -INDEX_SEGMENT.length);
  const rendered = await store.resolveRenderedRoute(routeId);
  if (rendered === null) {
    return null;
  }
  const servedByIndexFile = [rendered.documentPath, rendered.viewSourcePath].some(
    (path) => path !== null && !pathToRouteLocation(path).file,
  );
  return servedByIndexFile ? { routeId, rendered } : null;
}
