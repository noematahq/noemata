import { escapePointerSegment } from '@noemata/cwd/json';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { parseEntryRef } from '../catalog/entry_ref.ts';
import type { SourceDocument } from '../document/source_document.ts';
import { linkTargetsOf } from '../document/link_positions.ts';
import { readUseRef } from '../templates/walk_use_refs.ts';
import type { DocumentIssue } from './frame_store_errors.ts';
import { findMissingLinkParams } from './link_target.ts';
import { parseFrameId } from './frame_id.ts';
import { formatDynamicSegment } from './route_segment.ts';
import { matchRoute, type RouteTrie } from './route_trie.ts';

/**
 * A literal reference from a document to a route.
 * - `link`: a navigation target, in any position that `linkTargetsOf` yields.
 * - `embed`: a frame whose view the document renders against, in
 *   `@block/frame` or in the `frame` of `@block/context`.
 */
export interface RouteReference {
  kind: 'link' | 'embed';
  /** JSON pointer of the reference within the document. */
  pointer: string;
  target: { route: { id: string; params: readonly string[] } } | { frame: { id: string } };
}

/**
 * Yields every literal route reference of `document`, from the fragment
 * registry the document built while materializing. A reference whose id is
 * computed by an expression is not literal and is left out.
 */
export function* routeReferencesOf(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
): Generator<RouteReference> {
  for (const [fragmentPointer, fragment] of document.getFragments()) {
    for (const [key, input] of Object.entries(fragment)) {
      if (!isPlainObject(input)) {
        continue;
      }
      const pointer = `${fragmentPointer}/${escapePointerSegment(key)}`;
      if (key === '@block/frame') {
        yield* targetsOf('embed', pointer, input, 'route');
      } else if (key === '@block/context') {
        yield* targetsOf('embed', `${pointer}/frame`, input.frame, 'route');
      } else {
        for (const link of linkTargetsOf(key, input, pointer)) {
          yield* routeTargetsOf(link.pointer, link.target);
        }
      }
    }
  }
}

/** A literal reference from a link to a workspace file, in its `file` or `ref` arm. */
export interface FileReference {
  /** JSON pointer of the arm within the document. */
  pointer: string;
  path: string;
}

/**
 * Yields the literal file paths of the `file` and `ref` link arms of
 * `document`. A path computed by an expression is left out.
 */
export function* fileReferencesOf(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
): Generator<FileReference> {
  for (const [fragmentPointer, fragment] of document.getFragments()) {
    for (const [key, input] of Object.entries(fragment)) {
      if (!isPlainObject(input) || key === '@block/frame' || key === '@block/context') {
        continue;
      }
      const pointer = `${fragmentPointer}/${escapePointerSegment(key)}`;
      for (const { pointer: linkPointer, target } of linkTargetsOf(key, input, pointer)) {
        const file = isPlainObject(target.file) ? target.file.path : target.file;
        if (typeof file === 'string') {
          yield { pointer: `${linkPointer}/file`, path: file };
        }
        const ref = readUseRef(target.ref);
        const refPath = ref === undefined ? undefined : parseEntryRef(ref)?.path;
        if (refPath !== undefined) {
          yield { pointer: `${linkPointer}/ref`, path: refPath };
        }
      }
    }
  }
}

/** The routes of the literal route references of `document`. */
export function* literalRouteIds(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
): Generator<string> {
  for (const { target } of routeReferencesOf(document)) {
    if ('route' in target) {
      yield target.route.id;
    }
  }
}

/**
 * The targets of the `route` and `frame_id` arms of a link. The `to` arm is a
 * URL, and the `file` and `ref` arms name files.
 */
function* routeTargetsOf(
  pointer: string,
  link: Record<string, unknown>,
): Generator<RouteReference> {
  yield* targetsOf('link', `${pointer}/route`, link.route, 'route');
  yield* targetsOf('link', `${pointer}/frame_id`, link.frame_id, 'frame_id');
}

/**
 * Reads a route or frame id from a literal reference. `form` determines how to
 * interpret a string, and which field of an object holds the value.
 */
function* targetsOf(
  kind: RouteReference['kind'],
  pointer: string,
  reference: unknown,
  form: 'route' | 'frame_id',
): Generator<RouteReference> {
  const fields = isPlainObject(reference) ? reference : {};
  if (typeof fields.frame_id === 'string') {
    yield { kind, pointer, target: { frame: { id: fields.frame_id } } };
    return;
  }
  const id = typeof reference === 'string' ? reference : fields[form];
  if (typeof id !== 'string') {
    return;
  }
  const params = isPlainObject(fields.params) ? Object.keys(fields.params) : [];
  yield {
    kind,
    pointer,
    target: form === 'route' ? { route: { id, params } } : { frame: { id } },
  };
}

/**
 * Validates literal route references in a document. Reports missing routes
 * and sections for links and embeds. Checks missing params for links only;
 * embedded frames may leave route params unbound. Expression-computed IDs and
 * frame IDs are not checked here.
 */
export function validateFrameLinks(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
  trie: RouteTrie,
  sectionRouteIds: ReadonlySet<string>,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const { kind, pointer, target } of routeReferencesOf(document)) {
    if (!('route' in target)) {
      continue;
    }
    const { id, params } = target.route;
    // Page sections are not in the route trie; callers pass their IDs separately.
    if (matchRoute(trie, parseFrameId(id)) === null && !sectionRouteIds.has(id)) {
      issues.push({
        kind: 'link_target_not_found',
        message:
          kind === 'link'
            ? `Link target "${id}" does not resolve to a frame`
            : `Frame reference "${id}" does not resolve to a frame`,
        pointer,
      });
    }
    if (kind === 'link') {
      for (const placeholder of findMissingLinkParams(id, params)) {
        issues.push({
          kind: 'link_param_missing',
          message: `Link target "${id}" has no value for ${formatDynamicSegment(placeholder)}`,
          pointer,
        });
      }
    }
  }
  return issues;
}
