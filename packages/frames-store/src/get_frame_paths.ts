import type { FramePaths } from './frame_paths.ts';

export const FRAMES_DIR = '@frames';

export const FRAME_EXTENSION = 'frame.json';

/**
 * Extension for a standalone page file (`*.page.json`). A page supplies a
 * renderable {@link PageDefinition} but no view of its own — it borrows the view
 * of the nearest frame in its route chain (see the route trie). Pages share the
 * route-id namespace with frames.
 */
export const PAGE_EXTENSION = 'page.json';

/** Extension for a file of workflows that run on the view of the frame hosting it. */
export const WORKFLOWS_EXTENSION = 'workflows.json';

/**
 * The supported file extension for a {@link pathToFileId file route leaf}.
 * Markdown is the only file type routed today; its document renders within the
 * nearest frame in its route chain (see the route trie).
 */
export const MARKDOWN_EXTENSION = 'md';

const PATH_PREFIX = `${FRAMES_DIR}/`;
const INDEX_SUFFIX = '/index';

/** The two workspace paths a frame id can live at: flat and index forms. */
export function getFramePaths(id: string): string[] {
  return [`${FRAMES_DIR}/${id}.${FRAME_EXTENSION}`, `${FRAMES_DIR}/${id}/index.${FRAME_EXTENSION}`];
}

/** The two workspace paths a page id can live at: flat and index forms. */
export function getPagePaths(id: string): string[] {
  return [`${FRAMES_DIR}/${id}.${PAGE_EXTENSION}`, `${FRAMES_DIR}/${id}/index.${PAGE_EXTENSION}`];
}

/**
 * The `*.page.json` sitting exactly where a `*.frame.json` does — the flat and
 * index forms each keep their own shape (`x.frame.json` → `x.page.json`,
 * `x/index.frame.json` → `x/index.page.json`), so both collapse to the same
 * route as the frame they sit beside. Throws for a path that is not a frame.
 */
export function pagePathBeside(framePath: string): string {
  const suffix = `.${FRAME_EXTENSION}`;
  if (!framePath.endsWith(suffix)) {
    throw new Error(`Path "${framePath}" is not a valid .${FRAME_EXTENSION} path`);
  }
  return `${framePath.slice(0, -suffix.length)}.${PAGE_EXTENSION}`;
}

/** Returns the first {@link getFramePaths} candidate present in `tree`. */
export function findFramePath(tree: FramePaths, id: string): string | undefined {
  return getFramePaths(id).find((path) => tree.entries.has(path));
}

/** Returns the first {@link getPagePaths} candidate present in `tree`. */
export function findPagePath(tree: FramePaths, id: string): string | undefined {
  return getPagePaths(id).find((path) => tree.entries.has(path));
}

/**
 * Extract the route (`{Param}` placeholders intact) from a workspace path
 * carrying `extension`. The flat (`x.frame.json`) and index
 * (`x/index.frame.json`) forms collapse to the same id. Throws for paths that
 * don't match the expected layout.
 */
function idFromPath(path: string, extension: string): string {
  const suffix = `.${extension}`;
  if (!path.startsWith(PATH_PREFIX) || !path.endsWith(suffix)) {
    throw new Error(`Path "${path}" is not a valid .${extension} path`);
  }
  const middle = path.slice(PATH_PREFIX.length, path.length - suffix.length);
  if (middle.endsWith(INDEX_SUFFIX)) {
    return middle.slice(0, -INDEX_SUFFIX.length);
  }
  return middle;
}

/**
 * Inverse of {@link getFramePaths}: extract a frame's **frame id** (with
 * `{Param}` placeholders intact, e.g. `services/{ServiceName}`) from a
 * workspace path. Throws for paths that don't match a frame layout (a page path
 * included — use {@link pathToPageId} or {@link pathToDocumentId} for those).
 */
export function pathToFrameDocumentId(path: string): string {
  return idFromPath(path, FRAME_EXTENSION);
}

/** Inverse of {@link getPagePaths}: extract a page's page id from its path. */
export function pathToPageId(path: string): string {
  return idFromPath(path, PAGE_EXTENSION);
}

/**
 * Extract a file's route from its workspace path. Unlike frames and pages,
 * the id **keeps** the file's extension and never collapses an `index` form — so
 * `@frames/services/{ServiceName}/notes.md` → `services/{ServiceName}/notes.md`.
 */
export function pathToFileId(path: string): string {
  if (!path.startsWith(PATH_PREFIX)) {
    throw new Error(`Path "${path}" is not inside ${PATH_PREFIX}`);
  }
  return path.slice(PATH_PREFIX.length);
}

/**
 * The document id of any frame **or** page file path: its frame id or page id.
 * Both file types share one id namespace, so callers that hold a path of either
 * kind resolve it here.
 */
export function pathToDocumentId(path: string): string {
  return path.endsWith(`.${PAGE_EXTENSION}`)
    ? idFromPath(path, PAGE_EXTENSION)
    : idFromPath(path, FRAME_EXTENSION);
}

/** The file id of a path inside `@frames/` (see {@link pathToFileId}), and the path itself otherwise. */
export function fileIdOrPath(path: string): string {
  return path.startsWith(PATH_PREFIX) ? pathToFileId(path) : path;
}

/** Maps an index file to its folder and other files to their own IDs. */
export function pathToRouteLocation(path: string): { id: string; file: boolean } {
  for (const extension of [FRAME_EXTENSION, PAGE_EXTENSION, WORKFLOWS_EXTENSION]) {
    if (path.endsWith(`.${extension}`)) {
      return {
        id: idFromPath(path, extension),
        file: !path.endsWith(`${INDEX_SUFFIX}.${extension}`),
      };
    }
  }
  return { id: pathToFileId(path), file: true };
}

/** Returns the `@frames/`-relative folders that contain `path`, outermost first. */
export function pathFolders(path: string): string[] {
  if (!path.startsWith(PATH_PREFIX)) {
    return [];
  }
  const segments = path.slice(PATH_PREFIX.length).split('/');
  return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join('/'));
}

/**
 * The document id of a path that may not be a frame or page at all — the frame
 * id or page id of such a document, and the path itself for anything else (a
 * standalone Markdown file, a document outside `@frames/`). One definition of
 * the fallback, shared by the frame runtime and by the renderer, so a
 * `frame.render` span and the query spans beneath it report the same document.
 */
export function documentIdOrPath(path: string): string {
  try {
    return pathToDocumentId(path);
  } catch {
    return path;
  }
}

/**
 * Strips the workspace prefix and the basename from a file path,
 * leaving the parent directory inside `@frames/`. Used as the base
 * for relative `@block/use` / `@expr/use` ref resolution.
 *
 * Throws on paths outside `@frames/` — silently falling back to the
 * root would let `/bar/foo.json` look identical to `@frames/bar/foo.json`,
 * which is exactly the kind of magic that hides authoring mistakes.
 */
export function pathToBaseDir(path: string): string {
  if (!path.startsWith(PATH_PREFIX)) {
    throw new Error(`Path "${path}" is not inside ${PATH_PREFIX}`);
  }
  const rest = path.slice(PATH_PREFIX.length);
  const lastSlash = rest.lastIndexOf('/');
  return lastSlash === -1 ? '' : rest.slice(0, lastSlash);
}
