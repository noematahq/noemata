import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { resolveFrameLinkTarget, resolveLinkTargetText } from '../store/link_target.ts';
import { encodeFrameIdSegments } from '../store/frame_id.ts';
import { tupleToParams } from '../store/tuple_to_params.ts';
import { INHERITED_ROUTE_SEGMENT } from '../store/route_segment.ts';
import { splitBoundParams } from '../store/route_trie.ts';
import { ViewLookupHost } from '../store/view_lookup_host.ts';

export interface ResolveRouteParamsOptions {
  frameStore: FrameStore;
  dbEngine: DBEngine;
  /** Routable id whose declared params are being resolved. */
  routeId: string;
  /** Params the caller already knows; declared params absent here are sampled. */
  supplied: FrameRouteParams | undefined;
  /**
   * Window the sample is drawn from — the one the render will read at, from
   * {@link import('./render_window.ts').resolveRenderWindow}. Required, because
   * an unbounded sample scans all history and can return a value the render's
   * own window has no rows for, which renders an empty frame that validates
   * nothing.
   */
  timerange: AbsoluteTimerange;
  signal: AbortSignal;
  /** Shared host-param samples for one run; `null` disables reuse. */
  hostSamples: HostSamples | null;
}

/** Cached host-param samples keyed by route, window, and supplied host params. */
export type HostSamples = Map<string, Promise<FrameRouteParams | null>>;

/**
 * Budget for the sample lookup.
 *
 * The editor's 1 s default is wrong here in both directions. A window-bounded
 * lookup cannot stop at the first granules the way an unbounded one does — it
 * has to reach the window — so it reads far more rows (measured at 1.4 M in
 * 1.06 s for a host name over an hour of metrics). And a truncated read comes
 * back as an empty list under `timeout_overflow_mode: 'break'`, which reads as
 * "this column has no values" and skips the route. Nothing is waiting on a
 * keystroke here, so the lookup gets room to finish.
 */
const SAMPLE_TIMEOUT_MS = 10_000;

/**
 * Resolves missing route parameters by sampling their declared columns together
 * from one row. Returns `null` when no row has a value in every missing
 * column.
 *
 * Samples against the route's shared scope (`FrameStore.resolveSharedView`)
 * with known parameters substituted into the route. Frames whose parameters
 * are all bound contribute their `scope.where`. The sampled row must also
 * match every known parameter the route compares with a column. A source table
 * must carry all requested columns. `getViewNode` resolves the view node before
 * the missing parameters are available. Pages get their parameters and view
 * from the view-source frame chain.
 *
 * Sampling uses {@link ResolveRouteParamsOptions.timerange}, so the selected
 * sampled row is in the render window. A table without a timestamp expression is
 * sampled without a time filter.
 *
 * For an inherited route, samples host params from the host route. It samples
 * the inherited route's params under the concrete host.
 *
 * A parameter value can select a concrete route beside the requested pattern,
 * such as `checkout` for `services/checkout` beside `services/{ServiceName}`.
 * The lookup excludes those values, then retries without exclusions if no row
 * matches. Lookup errors do not trigger a retry.
 */
export async function resolveRouteParams(
  options: ResolveRouteParamsOptions,
): Promise<FrameRouteParams | null> {
  const { frameStore, dbEngine, routeId, supplied, timerange, signal } = options;

  let params: FrameRouteParams = { ...(supplied ?? {}) };
  const match = frameStore.matchRoutePath(routeId);
  const inherited = match?.inherited ?? null;
  const host = inherited?.host;
  let target = routeId;
  const unbound = host === undefined ? [] : splitBoundParams(host.params).unbound;
  if (inherited !== null && host !== undefined && unbound.length > 0) {
    if (unbound.some((name) => params[name] == null)) {
      // The cache key includes the host route, window, and supplied host params.
      const suppliedHost = Object.fromEntries(
        unbound.flatMap((name) => (params[name] == null ? [] : [[name, params[name]]])),
      );
      const key = JSON.stringify([host.matchedPath, timerange.start, timerange.end, suppliedHost]);
      let sample = options.hostSamples?.get(key);
      if (sample === undefined) {
        sample = resolveRouteParams({
          ...options,
          routeId: host.matchedPath,
          supplied: suppliedHost,
        });
        options.hostSamples?.set(key, sample);
      }
      const sampled = await sample;
      if (sampled === null) {
        return null;
      }
      params = { ...params, ...sampled };
    }
    // Resolve the inherited file under this concrete host.
    const hostParams = Object.fromEntries(unbound.map((name) => [name, params[name]!]));
    const hostInstance = encodeFrameIdSegments(
      resolveFrameLinkTarget(host.matchedPath, hostParams).segments,
    );
    target = `${hostInstance}/${INHERITED_ROUTE_SEGMENT}/${inherited.path}`;
  }
  // Bound route segments let the shared scope compare known params with their
  // columns. Params that name no segment are omitted.
  target = encodeFrameIdSegments(resolveLinkTargetText(target, params).segments);

  const { viewSourceId, params: declared } = await frameStore.resolveRoutePlan(target);
  const missing = declared.filter((param) => params[param.name] == null);
  if (missing.length === 0) {
    return params;
  }

  // The view binds the known params without comparing them. The lookup applies
  // the comparisons outside table CTEs because ClickHouse 26.8 can fail a
  // comparison inside the `otel_logs` CTE with `NOT_FOUND_COLUMN_IN_BLOCK`.
  // Sampling happens before a concrete route exists, so the lookup reads the
  // view of the requested pattern bound to the known values.
  using lookups = new ViewLookupHost(frameStore);
  let equals: Readonly<Record<string, string>> = {};
  const view = await lookups.discover(dbEngine, async () => {
    const shared = await frameStore.resolveSharedView(viewSourceId, target);
    equals = shared.equals;
    return shared.view;
  });

  // One row supplies every missing parameter, keeping related columns such as
  // a namespace and pod name together. Sampling is best-effort. A lookup error,
  // including a missing view scalar, is treated as no sampleable value.
  const overrides = frameStore.routeOverrideSegmentsOf(target);
  const excludes = Object.fromEntries(
    missing.flatMap((param) => {
      const values = overrides.get(param.name) ?? [];
      return values.length === 0 ? [] : [[param.column, values]];
    }),
  );
  const sample = (excluded: Readonly<Record<string, readonly string[]>>) =>
    dbEngine
      .metadata(view)
      .values({
        fields: missing.map((param) => param.column),
        equals,
        excludes: excluded,
        value: '',
        timerange,
        timeoutMs: SAMPLE_TIMEOUT_MS,
        limit: 1,
        signal,
      })
      .catch(() => null);
  // A failed lookup returns `null`; a second lookup would fail the same way.
  const rows = await sample(excludes);
  const [row] =
    (rows?.length === 0 && Object.keys(excludes).length > 0 ? await sample({}) : rows) ?? [];
  const sampled = row === undefined ? null : tupleToParams(row, missing);
  return sampled === null ? null : { ...params, ...sampled };
}
