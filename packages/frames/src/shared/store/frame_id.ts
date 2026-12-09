import { INHERITED_ROUTE_SEGMENT } from './route_segment.ts';

/**
 * Concrete frame id (`services/checkout`) ↔ its URL-path encoding.
 *
 * The frame route is a catch-all splat, so a `/` *between* segments stays
 * literal while special characters *within* a segment are percent-encoded.
 * {@link encodeFrameId} (used to build hrefs) and {@link splitFrameId}
 * (used to resolve a routed id back to its segments) are inverse halves of
 * one contract — change them together. `frame_id.test.ts` pins the
 * round-trip.
 */

/**
 * Encode one path segment. Percent-encodes everything `encodeURIComponent`
 * does, then restores `@` — a valid path char (`pchar`) that browsers and
 * `new URL()` keep literal, so there is no reason to render it as `%40`.
 * `{`/`}` stay encoded: they are in the WHATWG path percent-encode set, so a
 * conformant URL parser re-encodes them regardless. The restore is
 * unambiguous because `encodeURIComponent` escapes a literal `%` first
 * (`%` → `%25`), leaving `%40` only where the input had a real `@`.
 */
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%40/g, '@');
}

/**
 * Stands for the {@link INHERITED_ROUTE_SEGMENT} in parsed route segments. A
 * decoded param value can be any string, `+` included, so the separator is a
 * value no string equals.
 */
export const INHERITED_ROUTE_MARK: unique symbol = Symbol('inherited route');

/** A parsed route segment: decoded text, or the inherited-route separator. */
export type RouteSegment = string | typeof INHERITED_ROUTE_MARK;

/** Whether `segment` is decoded text rather than the inherited-route separator. */
export function isRouteText(segment: RouteSegment): segment is string {
  return typeof segment === 'string';
}

/** Encode a frame id into a URL path: per-segment, separators kept literal. */
export function encodeFrameId(id: string): string {
  return encodeFrameIdSegments(id.split('/'));
}

/**
 * Encode raw path segments into a concrete routed id. This is the ONLY way
 * to join segments into an id string — a raw `segments.join('/')` builds an
 * ambiguous id whenever a param value itself contains a `/` (e.g. an
 * operation named `GET /api/products`), and {@link splitFrameId}
 * would split it into the wrong segments.
 */
export function encodeFrameIdSegments(segments: readonly RouteSegment[]): string {
  return segments
    .map((segment) => (isRouteText(segment) ? encodeSegment(segment) : INHERITED_ROUTE_SEGMENT))
    .join('/');
}

/**
 * Split a frame id into its segments, decoding each once.
 *
 * A segment carrying a malformed escape (`100%discount` — a literal `%` some
 * producer failed to encode, or a hand-typed URL) is kept verbatim rather than
 * throwing: an id that doesn't round-trip should fail to *match* a route, not
 * blow up the caller. `FrameStore.revision$` decodes synchronously, outside the
 * observable, so a throw here escapes the resolve error handling entirely.
 */
export function splitFrameId(id: string): string[] {
  return id.split('/').map(decodeRouteSegment);
}

/**
 * Split a frame ID (or a route) into segments for route matching:
 * a literal {@link INHERITED_ROUTE_SEGMENT} becomes {@link INHERITED_ROUTE_MARK},
 * and every other segment is decoded as {@link splitFrameId} decodes
 * it, so an encoded `%2B` stays a value.
 */
export function parseFrameId(id: string): RouteSegment[] {
  return id
    .split('/')
    .map((segment) =>
      segment === INHERITED_ROUTE_SEGMENT ? INHERITED_ROUTE_MARK : decodeRouteSegment(segment),
    );
}

/** Decodes one route segment, keeping a segment with a malformed escape verbatim. */
export function decodeRouteSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Whether `frameId` addresses `targetId`, or a route nested below it.
 *
 * Both sides are segment-encoded by {@link encodeFrameIdSegments}, so
 * this compares two outputs of one encoder — a live route and a link's resolved
 * target agree on spelling by construction, which a comparison against a raw
 * URL path could not guarantee. Segment-aligned, so `services/checkout` does
 * not contain `services/checkout-staging`.
 */
export function isFrameIdWithin(frameId: string, targetId: string): boolean {
  return frameId === targetId || frameId.startsWith(`${targetId}/`);
}
