import { withHash, type File } from '@noemata/cwd/file_system';
import { isFileOfKind, overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import { pagePathBeside } from '@noemata/frames-store/get_frame_paths.ts';
import { isDocumentPath } from './resolve_run_target.ts';

/** A page definition with optional templates and routes. */
export interface PageOverride {
  page: unknown;
  templates?: unknown;
  /**
   * The page definition's `routes`. On a target with a page, `routes.children`
   * adds to that page's sections and replaces the ones with the same key.
   */
  routes?: unknown;
}

/** Returns the section names declared in `override.routes.children`. */
export function overrideSectionKeys(override: PageOverride | null): ReadonlySet<string> {
  const routes = override?.routes;
  const children =
    routes !== null && typeof routes === 'object' && 'children' in routes ? routes.children : null;
  return new Set(children !== null && typeof children === 'object' ? Object.keys(children) : []);
}

/** Block ID of the table that {@link adHocTablePage} renders. */
const AD_HOC_QUERY_BLOCK_ID = 'query';

/** Returns a page with one table block over `from`: semantic SQL text or a table-valued expression. */
export function adHocTablePage(from: unknown): PageOverride {
  return { page: { '@block/table': { id: AD_HOC_QUERY_BLOCK_ID, from } } };
}

/**
 * Carries an ad-hoc page as an overlay for a page document or as a virtual page
 * beside a frame document.
 *
 * For `*.page.json`, the injected overlay replaces the page while preserving
 * other on-disk overrides. It applies after the `.overrides` file.
 *
 * For `*.frame.json`, the virtual `*.page.json` is placed beside the frame and
 * titled with `routeId`, allowing the page to render against the frame's view.
 *
 * Both forms preserve the frame's view, params, route, and relative
 * `@block/use` references. Validation errors name the document carrying the
 * ad-hoc page.
 */
export type RenderOverride = { overlay: RenderOverrideFile } | { virtual: RenderOverrideFile };

/** The workspace file carrying the ad-hoc page and its rendered document path. */
export interface RenderOverrideFile {
  path: string;
  text: string;
  /** Workspace path of the document now carrying the page — the static gate's target. */
  renderedPath: string;
}

/** The file an ad-hoc page became, whichever mechanism carries it. */
export function renderedFile(carried: RenderOverride): RenderOverrideFile {
  return 'overlay' in carried ? carried.overlay : carried.virtual;
}

/** Returns the file or injected overlay needed to carry the page. `null` returns empty inputs. */
export function carriedStoreInputs(carried: RenderOverride | null): {
  files: File[];
  injected: Map<string, string> | undefined;
} {
  if (carried === null) {
    return { files: [], injected: undefined };
  }
  const file = renderedFile(carried);
  return 'overlay' in carried
    ? { files: [], injected: new Map([[file.path, file.text]]) }
    : {
        files: [withHash({ path: file.path, contents: { string: file.text } })],
        injected: undefined,
      };
}

export function toRenderOverride(
  documentPath: string,
  override: PageOverride,
  routeId: string,
): RenderOverride {
  if (!isDocumentPath(documentPath)) {
    throw new Error(`${documentPath} is not a frame or page document.`);
  }
  const body = {
    page: override.page,
    ...(override.templates !== undefined ? { templates: override.templates } : {}),
    ...(override.routes !== undefined ? { routes: override.routes } : {}),
  };

  if (isFileOfKind(documentPath, 'page')) {
    // The document already has a page; the overlay replaces it and leaves the
    // authored title, which is why the override carries none.
    return {
      overlay: {
        path: overlayPathFor(documentPath)!,
        text: JSON.stringify(body),
        renderedPath: documentPath,
      },
    };
  }
  const path = pagePathBeside(documentPath);
  // A whole page document, so it needs a title of its own; the route it renders
  // is the only name this page has.
  return {
    virtual: { path, text: JSON.stringify({ title: routeId, ...body }), renderedPath: path },
  };
}
