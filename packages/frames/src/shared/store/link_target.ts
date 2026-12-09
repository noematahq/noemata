/**
 * A frame link target (`service/{ServiceName}/traces/{TraceId}`) and how it
 * splits into a concrete path plus query params.
 *
 * A link names the *pattern* id of the frame it points at; the `{Name}`
 * placeholders embedded in that id are the link's route params. Recognizing
 * them reuses the whole-segment `{Name}` grammar the route trie uses
 * ({@link parseDynamicSegment}) — so a link and the frame it targets agree on
 * what counts as a parameter, and the syntax lives in exactly one place.
 */

import { decodeRouteSegment, INHERITED_ROUTE_MARK, type RouteSegment } from './frame_id.ts';
import {
  formatDynamicSegment,
  INHERITED_ROUTE_SEGMENT,
  parseDynamicSegment,
} from './route_segment.ts';

/**
 * One segment of a link target: a literal `static` segment, or a `param`
 * placeholder (`{ServiceName}` → `{ param: 'ServiceName' }`).
 */
export type LinkSegment = { static: string } | { param: string };

/** Parse a link target into its ordered {@link LinkSegment}s. */
export function parseLinkTarget(name: string): LinkSegment[] {
  return name.split('/').map((segment) => {
    const param = parseDynamicSegment(segment);
    return param === null ? { static: segment } : { param };
  });
}

/** The placeholder names a link target declares, in order. */
export function getLinkPlaceholders(name: string): string[] {
  return parseLinkTarget(name).flatMap((segment) => ('param' in segment ? [segment.param] : []));
}

/**
 * Placeholders in `name` that have no matching key in `providedKeys`. A
 * purely syntactic check — no frame load, no value resolution — so it holds
 * even when param values are unresolved expressions. Extra keys are allowed:
 * they become query params, not path segments.
 */
export function findMissingLinkParams(name: string, providedKeys: Iterable<string>): string[] {
  const provided = new Set(providedKeys);
  return getLinkPlaceholders(name).filter((placeholder) => !provided.has(placeholder));
}

/** A link target split into the concrete path and the query string. */
export interface FrameLinkTarget {
  /**
   * Raw (un-encoded) concrete path segments, with the inherited-route separator
   * as {@link INHERITED_ROUTE_MARK} so encoding keeps it literal.
   */
  segments: RouteSegment[];
  /** Params not consumed by a placeholder — destined for the query string. */
  query: Record<string, string>;
}

/**
 * Substitute `params` into `name`'s placeholders (in order) to form the path
 * segments, routing every remaining param key to the query string. A
 * placeholder with no value is kept literal (`{Name}`) so a missing param
 * surfaces as a visibly broken link rather than `/undefined`; link validation
 * ({@link findMissingLinkParams}, run offline and at render) flags it upstream.
 */
export function resolveFrameLinkTarget(
  name: string,
  params: Record<string, string> = {},
): FrameLinkTarget {
  return substituteLinkTarget(name, params, (segment) => segment);
}

/**
 * {@link resolveFrameLinkTarget} for a link id written as frame text:
 * each static segment is decoded, so an already-encoded prefix is encoded once.
 */
export function resolveLinkTargetText(
  name: string,
  params: Record<string, string> = {},
): FrameLinkTarget {
  return substituteLinkTarget(name, params, decodeRouteSegment);
}

function substituteLinkTarget(
  name: string,
  params: Record<string, string>,
  staticText: (segment: string) => string,
): FrameLinkTarget {
  const consumed = new Set<string>();
  const segments = parseLinkTarget(name).map((segment): RouteSegment => {
    if ('static' in segment) {
      return segment.static === INHERITED_ROUTE_SEGMENT
        ? INHERITED_ROUTE_MARK
        : staticText(segment.static);
    }
    const value = params[segment.param];
    if (value === undefined) {
      return formatDynamicSegment(segment.param);
    }
    consumed.add(segment.param);
    return value;
  });

  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (!consumed.has(key)) {
      query[key] = value;
    }
  }

  return { segments, query };
}
