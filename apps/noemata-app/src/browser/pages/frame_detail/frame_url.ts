import { useSearch } from '@tanstack/react-router';
import { useMemo } from 'react';
import { encodeFrameIdSegments } from '@noemata/frames/shared/store/frame_id.ts';
import { resolveFrameLinkTarget } from '@noemata/frames/shared/store/link_target.ts';
import { timerangeStateCodec } from '@noemata/frames/shared/blocks/runtime/state/state_codecs.ts';
import { shownTimerangeParams } from '@noemata/frames/shared/blocks/nodes/seed_timerange.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import { useRouteTimerangeDefault } from '../../components/current_view/use_route_timerange.ts';

/**
 * Query params that are *ambient view state* — owned by a root-level
 * `@expr/url_state` binding rather than by any one frame — and so carry over
 * when navigating from one frame to another. Today that is exactly the primary
 * timerange (`from` / `to` / `compare`), which every frame boundary seeds from
 * its route's `settings.default_timerange`. The timerange codec supplies the
 * parameter names. Links carry the displayed range, including the route's
 * default range. Frame-local state, such as a tab or secondary range, stays on
 * its frame.
 *
 * The set is static by choice. A runtime registry — a
 * `scope: 'ambient' | 'frame'` flag on `@expr/url_state`, where `'ambient'`
 * bindings register their slot names on mount so the carried set varies per
 * page — pays for its mount/unmount bookkeeping once a second,
 * conditionally-mounted ambient binding exists. The timerange is always
 * mounted at the root, so today such a registry would track one constant. Add
 * it when that second consumer appears.
 */
const AMBIENT_SEARCH_KEYS: readonly string[] = timerangeStateCodec.subnames;

/**
 * The ambient slots of a router search object, as query strings. TanStack
 * Router parses a numeric query value into a number, so an epoch-millisecond
 * bound (`?from=1781200800000`) arrives as one.
 */
function ambientSlots(search: Readonly<Record<string, unknown>>): Record<string, string> {
  const slots: Record<string, string> = {};
  for (const key of AMBIENT_SEARCH_KEYS) {
    const value = search[key];
    if (typeof value === 'string') {
      slots[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      slots[key] = String(value);
    }
  }
  return slots;
}

/**
 * Returns the ambient params of `search`. A route with `defaultTimerange` uses
 * the range it shows; a route with no timerange seed (`null`) uses its URL
 * params unchanged.
 */
export function ambientParams(
  search: Readonly<Record<string, unknown>>,
  defaultTimerange: ExprTimerangeInput | null,
): Record<string, string> {
  const slots = ambientSlots(search);
  return defaultTimerange === null ? slots : shownTimerangeParams(slots, defaultTimerange);
}

/**
 * A frame target with path and query apart, in the router's own vocabulary.
 *
 * The two stay separate because the router keeps them separate: `buildLocation`
 * does not split a query out of `to`, so a joined href handed to `<Link to>`
 * lands whole in the pathname — navigation happens to survive (the string
 * reassembles into the same URL) but path comparison, and with it
 * `activeOptions`, never matches. Hand these to a `<Link>`; join them with
 * {@link frameLinkHref} only where an actual `href` attribute is written.
 */
export interface FrameLinkOptions {
  /** Path, percent-encoded per segment. */
  to: string;
  /** Query params, key-sorted so a joined URL is stable and deterministic. */
  search: Record<string, string>;
}

function frameLinkOptions(encodedPath: string, query: Record<string, string>): FrameLinkOptions {
  const search: Record<string, string> = {};
  for (const key of Object.keys(query).sort()) {
    search[key] = query[key]!;
  }
  return { to: `/@frames/${encodedPath}`, search };
}

/** {@link FrameLinkOptions} joined into a single href, for an `href` attribute. */
function frameLinkHref({ to, search }: FrameLinkOptions): string {
  const keys = Object.keys(search);
  if (keys.length === 0) {
    return to;
  }
  const searchParams = new URLSearchParams();
  for (const key of keys) {
    searchParams.set(key, search[key]!);
  }
  return `${to}?${searchParams.toString()}`;
}

/**
 * A route split into its concrete path and the query params it
 * implies. `params` fill the id's `{Name}` placeholders; a key that fills no
 * placeholder reaches the query too (the shorthand `@block/frame` and
 * `@block/link` targets use), losing to an explicit `query` and winning over
 * the ambient params. Values are raw/decoded (`GET /api/products`, not
 * `GET%20%2Fapi%2Fproducts`) — the path is encoded per segment here.
 */
function routeTarget(
  name: string,
  params: Record<string, string> | undefined,
): { encodedPath: string; leftovers: Record<string, string> } {
  const target = resolveFrameLinkTarget(name, params);
  return { encodedPath: encodeFrameIdSegments(target.segments), leftovers: target.query };
}

/**
 * Build a frame detail href from a route, decoded `params` for its
 * `{Name}` placeholders, and `query` params — see {@link routeTarget}.
 *
 * Passing an already-encoded frame id here double-escapes it; use
 * {@link buildFrameHref} for those.
 */
export function buildRouteHref(
  name: string,
  params?: Record<string, string>,
  query?: Record<string, string>,
): string {
  const { encodedPath, leftovers } = routeTarget(name, params);
  return frameLinkHref(frameLinkOptions(encodedPath, { ...leftovers, ...query }));
}

/**
 * Build a frame detail href from a frame id — what
 * `matchRoute` / `getFrameId()` / `frameEntryFrameId` produce, with
 * its segments already percent-encoded. The path passes through untouched, so
 * a `%2F` is not escaped a second time; a frame id has no placeholders to
 * fill, so `query` is the only params channel.
 *
 * The counterpart of `@block/frame`'s `{ instance_id }` reference.
 */
export function buildFrameHref(frameId: string, query?: Record<string, string>): string {
  return frameLinkHref(frameLinkOptions(frameId, query ?? {}));
}

/**
 * Returns {@link FrameLinkOptions} for a route. Pass ambient params from
 * {@link useAmbientSearch} in `query` to carry the displayed range.
 */
export function buildFrameHrefOptions(
  name: string,
  params?: Record<string, string>,
  query?: Record<string, string>,
): FrameLinkOptions {
  const { encodedPath, leftovers } = routeTarget(name, params);
  return frameLinkOptions(encodedPath, { ...leftovers, ...query });
}

/**
 * Adds ambient params (from {@link useAmbientSearch}) to a frame link that was
 * built without them, such as a command palette result. Params already in
 * `href` take precedence, as explicit `query` params do in the builders.
 */
export function withAmbientSearch(href: string, ambient: Record<string, string>): string {
  const url = new URL(href, 'http://noemata.invalid');
  const query: Record<string, string> = { ...ambient };
  for (const [key, value] of url.searchParams) {
    query[key] = value;
  }
  const search: Record<string, string> = {};
  for (const key of Object.keys(query).sort()) {
    search[key] = query[key]!;
  }
  return frameLinkHref({ to: url.pathname, search });
}

/**
 * Returns the main content route's ambient params from TanStack Router's
 * search state and `RouteTimerangeContext`. Pass the result to a frame-link
 * builder or {@link withAmbientSearch}; the returned params update when the
 * displayed range changes.
 */
export function useAmbientSearch(): Record<string, string> {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const defaultTimerange = useRouteTimerangeDefault();
  // Keyed on the values, so the result keeps its identity across renders and
  // the links memoized on it do not rebuild.
  const slotsKey = JSON.stringify(ambientSlots(search));
  return useMemo(
    () => ambientParams(JSON.parse(slotsKey) as Record<string, string>, defaultTimerange),
    [slotsKey, defaultTimerange],
  );
}
