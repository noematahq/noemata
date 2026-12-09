/**
 * The grammar for a dynamic frame-route segment.
 *
 * A path segment is *dynamic* when the whole segment is a single brace
 * group — `{ServiceName}` binds the param `ServiceName`. Braces are used
 * (rather than a `$` prefix) because frame ids are file paths: a lone
 * `{Name}` is inert in an interactive shell, whereas `$Name` is expanded
 * and would have to be escaped. The grammar is whole-segment only:
 * `trace-{Id}` is *not* dynamic.
 *
 * This never collides with SQL placeholders (`{Column:Type}`) — those live
 * in view `where` strings, a different domain, and always carry a `:Type`.
 *
 * Centralized here so the syntax lives in exactly one place; the route
 * trie, route validation, and the runtime's concrete-id derivation all
 * go through these two functions.
 */

const DYNAMIC_SEGMENT = /^\{([^/{}]+)\}$/;

/**
 * Returns the param name of a dynamic segment (`"{X}"` → `"X"`), or `null`
 * when the segment is static.
 */
export function parseDynamicSegment(segment: string): string | null {
  return DYNAMIC_SEGMENT.exec(segment)?.[1] ?? null;
}

/**
 * Returns the segments of `routeId` with each dynamic segment replaced by its
 * value in `params`, or `null` when a dynamic segment has no value. The root
 * id `''` has no segments.
 */
export function substituteRouteParams(
  routeId: string,
  params: Record<string, string>,
): string[] | null {
  if (routeId === '') {
    return [];
  }
  const segments: string[] = [];
  for (const segment of routeId.split('/')) {
    const name = parseDynamicSegment(segment);
    const value = name === null ? segment : params[name];
    if (value === undefined) {
      return null;
    }
    segments.push(value);
  }
  return segments;
}

/** Formats a param name as its dynamic segment (`"X"` → `"{X}"`). */
export function formatDynamicSegment(paramName: string): string {
  return `{${paramName}}`;
}

/**
 * Route segment that separates a host from an inherited route, as in
 * `services/checkout/+/detections`. A reserved URL character, so a param value
 * `+` is always percent-encoded (`%2B`) and never reads as the separator.
 */
export const INHERITED_ROUTE_SEGMENT = '+';

/** Route of the `+` layer held by `routeId`: `+` at the root, `services/+` below `services`. */
export function inheritedLayerId(routeId: string): string {
  return routeId === '' ? INHERITED_ROUTE_SEGMENT : `${routeId}/${INHERITED_ROUTE_SEGMENT}`;
}

/** How many {@link INHERITED_ROUTE_SEGMENT} segments a route or document ID holds. */
export function inheritedSegmentCount(id: string): number {
  return id.split('/').filter((segment) => segment === INHERITED_ROUTE_SEGMENT).length;
}

/**
 * The host part of a route or frame id: the segments before its
 * {@link INHERITED_ROUTE_SEGMENT}, `''` for a route at the workspace root, and
 * the id itself for a route that is not inherited.
 */
export function inheritedHostId(id: string): string {
  const segments = id.split('/');
  const mark = segments.indexOf(INHERITED_ROUTE_SEGMENT);
  return mark === -1 ? id : segments.slice(0, mark).join('/');
}
