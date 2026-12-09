import { createPathMatcher } from '@noemata/cwd/file_system';
import type { CatalogOwner } from '@noemata/frames-schema/blocks/nodes/expressions/catalog/catalog_expression_input.ts';
import type { FileFrame } from '../store/file_frame.ts';
import { isRouteText, parseFrameId, type RouteSegment } from '../store/frame_id.ts';
import { inheritedHostId, parseDynamicSegment } from '../store/route_segment.ts';

/** The route whose files a catalog lists, and whether routes below it are included. */
export interface CatalogOwnerFilter {
  /** Encoded frame ID, e.g. `services/checkout`. */
  frameId: string;
  scope: CatalogOwner;
}

/** Selects the files that a workspace catalog lists. */
export interface CatalogFilter {
  /** Workspace path globs; a pattern starting with `!` excludes. `null` selects every file. */
  paths: readonly string[] | null;
  /** `null` selects files regardless of the frame that hosts them. */
  owner: CatalogOwnerFilter | null;
}

/** Selects every file. */
export const ALL_CATALOG_FILES: CatalogFilter = { paths: null, owner: null };

/** The frame hosting a file, as the matcher reads it. */
export type CatalogFileHost = Pick<FileFrame, 'frameId' | 'frameDocumentId'>;

/**
 * Returns a predicate over a file's path and the frame hosting the file, or
 * `null` for a file no frame hosts, which is treated as hosted by the
 * workspace root. The callback runs only for files that match `filter.paths`.
 * With the `imports` scope, `imports` holds the frame document IDs the
 * owner's frames import; a file whose host frame is among them is selected.
 */
export function catalogFileMatcher(
  filter: CatalogFilter,
  imports: ReadonlySet<string> | null = null,
): (path: string, host: () => CatalogFileHost | null) => boolean {
  const matchesPath =
    filter.paths === null ? null : createPathMatcher({ patterns: [...filter.paths] });
  const { owner } = filter;
  if (owner?.scope === 'imports' && imports === null) {
    throw new Error("The 'imports' owner scope needs the imported frames.");
  }
  const ownerSegments = owner === null ? [] : routeSegments(owner.frameId);
  return (path, host) => {
    if (matchesPath !== null && !matchesPath(path)) {
      return false;
    }
    if (owner === null) {
      return true;
    }
    const hosting = host();
    if (owner.scope === 'imports' && hosting !== null && imports!.has(hosting.frameDocumentId)) {
      return true;
    }
    return ownsRoute(
      hosting === null ? [] : routeSegments(inheritedHostId(hosting.frameId)),
      ownerSegments,
      owner.scope === 'self' ? 'self' : 'subtree',
    );
  };
}

/**
 * Whether the frame `frameId` is the frame `owner`, or with `subtree` a route
 * below it. A `{Name}` placeholder segment of `frameId` matches any owner
 * segment.
 */
export function ownsFrame(frameId: string, owner: string, scope: 'self' | 'subtree'): boolean {
  return ownsRoute(routeSegments(frameId), routeSegments(owner), scope);
}

/**
 * Whether the host frame `host` is the frame `owner`, or
 * with `subtree` a route below it. A host segment that is an unbound `{Name}`
 * placeholder matches any owner segment.
 */
function ownsRoute(
  host: readonly RouteSegment[],
  owner: readonly RouteSegment[],
  scope: 'self' | 'subtree',
): boolean {
  if (scope === 'self' ? host.length !== owner.length : host.length < owner.length) {
    return false;
  }
  return owner.every((segment, index) => {
    const pattern = host[index]!;
    return (
      pattern === segment ||
      (isRouteText(pattern) && isRouteText(segment) && parseDynamicSegment(pattern) !== null)
    );
  });
}

function routeSegments(id: string): RouteSegment[] {
  return id === '' ? [] : parseFrameId(id);
}

/** A string that is equal for two filters exactly when they select the same files. */
export function catalogFilterKey(filter: CatalogFilter): string {
  return JSON.stringify([filter.paths, filter.owner]);
}
