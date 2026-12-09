import { useSearch } from '@tanstack/react-router';
import { encodeFrameIdSegments } from '@noemata/frames/shared/store/frame_id.ts';
import { resolveFrameLinkTarget } from '@noemata/frames/shared/store/link_target.ts';
import { timerangeStateCodec } from '@noemata/frames/shared/blocks/runtime/state/state_codecs.ts';

/**
 * Query params that are *ambient view state* — owned by a root-level
 * `@expr/url_state` binding rather than by any one frame — and so carry over
 * when navigating from one frame to another. Today that is exactly the primary
 * timerange (`from` / `to`), which every frame boundary seeds from its route's
 * `settings.default_timerange`; the names are sourced from the timerange codec
 * so this set can't drift from it. Carrying them is also what makes a target's
 * own default a *cold-entry* default: following a link keeps the window you
 * were looking at. Frame-local view state (a `tab`, a secondary range) is
 * intentionally excluded — it must not leak across frames.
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

/** {@link readAmbientSearchParams}' memo — see there. */
let ambientCache: { search: string; params: Record<string, string> } | null = null;

/**
 * The ambient params (see {@link AMBIENT_SEARCH_KEYS}) present in the live URL,
 * as raw query strings. Empty outside the browser. The values pass through
 * verbatim — {@link frameLinkHref} re-encodes them — so the readable `now-15m`
 * form round-trips unchanged.
 *
 * Memoized on the search string: every link in a render reads the same URL, and
 * the nav rail alone calls this once per row. Callers spread the result, so the
 * shared object is never mutated.
 */
function readAmbientSearchParams(): Record<string, string> {
  if (typeof window === 'undefined') {
    return {};
  }
  const search = window.location.search;
  if (ambientCache?.search === search) {
    return ambientCache.params;
  }
  const searchParams = new URLSearchParams(search);
  const ambient: Record<string, string> = {};
  for (const key of AMBIENT_SEARCH_KEYS) {
    const value = searchParams.get(key);
    if (value !== null) {
      ambient[key] = value;
    }
  }
  ambientCache = { search, params: ambient };
  return ambient;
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
 * Build a frame href for *in-app navigation away from the current frame*,
 * carrying the ambient view state (the timerange — see
 * {@link AMBIENT_SEARCH_KEYS}) over to the target so the user keeps their
 * window when they follow a link, breadcrumb, or search result. Anything the
 * caller spells — an explicit `query`, or a leftover `params` key — wins over
 * the ambient params, so a link that pins its own timerange still overrides
 * the inherited one. Use {@link buildRouteHref} directly for context-free
 * hrefs (e.g. the home page's recent list), where pinning the current window
 * would be wrong.
 */
export function buildRouteLink(
  name: string,
  params?: Record<string, string>,
  query?: Record<string, string>,
): string {
  return frameLinkHref(buildRouteLinkOptions(name, params, query));
}

/**
 * {@link buildRouteLink} for a frame id — carries the
 * ambient view state onto a breadcrumb, recent, or top-bar href built from a
 * `frameId` rather than a pattern.
 */
export function buildFrameLink(frameId: string, query?: Record<string, string>): string {
  return frameLinkHref(buildFrameLinkOptions(frameId, query));
}

/**
 * {@link buildRouteLink} as {@link FrameLinkOptions}, for handing a pattern
 * target to the router rather than to an `href` attribute.
 */
export function buildRouteLinkOptions(
  name: string,
  params?: Record<string, string>,
  query?: Record<string, string>,
): FrameLinkOptions {
  const { encodedPath, leftovers } = routeTarget(name, params);
  return frameLinkOptions(encodedPath, { ...readAmbientSearchParams(), ...leftovers, ...query });
}

/**
 * Context-free {@link buildRouteLinkOptions} — the caller supplies the ambient
 * params (from {@link useAmbientSearch}) instead of reading them imperatively.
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
 * {@link buildFrameLink} as {@link FrameLinkOptions}, for handing an
 * frame id to the router rather than to an `href`
 * attribute.
 */
export function buildFrameLinkOptions(
  frameId: string,
  query?: Record<string, string>,
): FrameLinkOptions {
  return frameLinkOptions(frameId, { ...readAmbientSearchParams(), ...query });
}

/**
 * The ambient params (see {@link AMBIENT_SEARCH_KEYS}) read reactively from
 * TanStack Router's search state, so a component that calls this hook
 * re-renders when `from` / `to` change. Components that render frame-link
 * hrefs should use this hook and pass the result to a context-free builder
 * ({@link buildFrameHref}, {@link buildRouteHref}) so the hrefs
 * update when the timerange changes. The imperative `build*Link` versions
 * read `window.location.search` at call time and are for non-React callers
 * (agent tools, search providers) where the URL is current by construction.
 */
export function useAmbientSearch(): Record<string, string> {
  const search = useSearch({ strict: false }) as Record<string, string>;
  const ambient: Record<string, string> = {};
  for (const key of AMBIENT_SEARCH_KEYS) {
    const value = search[key];
    if (value !== undefined && typeof value === 'string') {
      ambient[key] = value;
    }
  }
  return ambient;
}
