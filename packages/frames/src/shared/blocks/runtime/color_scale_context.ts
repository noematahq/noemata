import type { Observable } from 'rxjs';
import { BehaviorSubject, distinctUntilChanged, map } from 'rxjs';
import { abortableShareReplay } from '../util/abortable_share_replay.ts';
import { shallowEqual } from '../util/shallow_equal.ts';
import { categoricalColorValue } from './categorical_palette.ts';
import type { ContextKeyLike } from './context/context_key.ts';
import { useOptionalContext } from './hooks/use_context.ts';

/**
 * Coordinates categorical colour scales across the charts of a single frame so
 * the same value gets the same colour in every chart that opts in — without
 * assuming the charts see the same set of values.
 *
 * A chart opts in by authoring a `share` key on its colour scale. Every chart
 * sharing a key registers the distinct values it observes; the coordinator takes
 * the **sorted union** of all of them and assigns each value a colour by its rank
 * in that union (into the default categorical ramp — see
 * {@link categoricalColorValue}). Each chart then reads back the assignment and
 * colours only its own subset, so a chart missing a value still gives the values
 * it *does* have their union-rank colour rather than a shifted local-rank one.
 *
 * The union is recomputed as contributors come and go, so a late-loading sibling
 * that introduces a new value can shift colours once while the page settles —
 * the deterministic-at-rest trade the sorted union makes over never-reshuffle.
 *
 * Deliberately frame-scoped: a shared key pools charts within one frame, not
 * across frames. Cross-frame stability would need persisted assignments, a
 * separate concern.
 */
export interface ColorScaleAPI {
  /** Register a contributor's observed values under `key`; returns its handle. */
  add(key: string, values: readonly string[]): ColorScaleHandle;
  /**
   * Replace a contributor's values in place, keeping its handle. A no-op once
   * the handle has been removed, so a late emission never resurrects it.
   */
  update(handle: ColorScaleHandle, values: readonly string[]): void;
  /** Drop a contributor. Idempotent. */
  remove(handle: ColorScaleHandle): void;
  /**
   * The `value → colour` assignment for `key`: the sorted union of every
   * contributor's values, each mapped to a categorical colour by its rank.
   * Replays its latest value and updates as contributors change. Subscribing to
   * a key with no contributors yet yields an empty map (then fills in).
   */
  assignment$(key: string): Observable<ReadonlyMap<string, string>>;
}

const COLOR_SCALE_HANDLE = Symbol('ColorScaleHandle');

/**
 * Opaque identity for one contributor, minted by `add`. Carries its `key` so
 * `update` / `remove` find the right bucket. Identity lives outside the value
 * list (a plain array) so `update` can swap the content without re-minting.
 */
interface ColorScaleHandle {
  readonly [COLOR_SCALE_HANDLE]: true;
  readonly key: string;
}

export const COLOR_SCALE_CONTEXT_KEY = '_colorScale';
const ColorScaleContext: ContextKeyLike<ColorScaleAPI> = COLOR_SCALE_CONTEXT_KEY;

export function useColorScaleContext() {
  return useOptionalContext(ColorScaleContext);
}

/**
 * A colour scale as the sharing gate reads it — the subset of options common to
 * `PlotScaleColorOptions` and `HierarchyColorScale`, whose `range` types differ.
 */
export interface SharableColorScale {
  share?: string;
  domain?: readonly (string | number)[];
  range?: unknown;
  scheme?: string;
}

/**
 * The key a colour scale opts into sharing with, or `undefined` when it doesn't
 * share.
 *
 * Anything that pins the colours outright wins over sharing: an explicit
 * `domain` / `range` (including a resolved `{ palette }`) sets them directly,
 * and a `scheme` picks the ramp positionally — which can't agree across charts
 * that see different subsets, the very thing sharing exists to fix. A scheme
 * would also collide with the range sharing resolves to: Plot rejects the pair
 * (`unknown quantitative scheme`) rather than letting the range win.
 *
 * The single home for this rule — both chart families gate on it.
 */
export function sharedColorScaleKey(scale: SharableColorScale | undefined): string | undefined {
  if (scale?.share === undefined) {
    return undefined;
  }
  const pinned =
    scale.domain !== undefined || scale.range !== undefined || scale.scheme !== undefined;
  return pinned ? undefined : scale.share;
}

/** Locale-independent, stable ordering for the union — matches Plot's default ascending domain sort. */
function compareValues(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The sorted union of every contributor's values under one key. */
function unionDomain(contributors: Iterable<readonly string[]>): string[] {
  const union = new Set<string>();
  for (const values of contributors) {
    for (const value of values) {
      union.add(value);
    }
  }
  return [...union].sort(compareValues);
}

/**
 * A resolved categorical colour scale: a chart's own domain values zipped to
 * the colours the shared assignment gave them.
 */
export interface SharedColorRange {
  domain: string[];
  range: string[];
}

/**
 * Assign each value in `domain` its categorical colour by rank. `domain` must
 * already be sorted — the colour is a function of position, so the same value
 * lands on the same colour for every chart reading this key.
 */
export function assignmentForDomain(domain: readonly string[]): ReadonlyMap<string, string> {
  return new Map(domain.map((value, index) => [value, categoricalColorValue(index)]));
}

/**
 * Project a chart's own values into an explicit `{ domain, range }` for the
 * render layer, using a shared assignment. The domain is the chart's own values,
 * sorted; each gets its assigned colour, falling back to its **local** rank
 * colour for a value the assignment doesn't cover yet (the registration effect
 * runs just after render, so this only bridges a single frame — and for a chart
 * whose values equal the union, local rank already equals union rank, so there
 * is no flash).
 */
export function projectSharedColorRange(
  values: readonly string[],
  assignment: ReadonlyMap<string, string>,
): SharedColorRange {
  const domain = [...new Set(values)].sort(compareValues);
  const range = domain.map((value, index) => assignment.get(value) ?? categoricalColorValue(index));
  return { domain, range };
}

/** One key's live set of contributors and its derived, shared assignment stream. */
interface KeyBucket {
  readonly contributors: Map<ColorScaleHandle, readonly string[]>;
  readonly domain$: BehaviorSubject<string[]>;
  readonly assignment$: Observable<ReadonlyMap<string, string>>;
}

export function createColorScaleAPI(): ColorScaleAPI {
  const buckets = new Map<string, KeyBucket>();

  function bucketFor(key: string): KeyBucket {
    let bucket = buckets.get(key);
    if (!bucket) {
      const domain$ = new BehaviorSubject<string[]>([]);
      const assignment$ = domain$.pipe(
        // Contributors re-emit a freshly built array on every data refresh, so
        // without this an unchanged set would still re-notify every reader and
        // rebuild its scale.
        distinctUntilChanged<string[]>(shallowEqual),
        map(assignmentForDomain),
        abortableShareReplay(),
      );
      bucket = { contributors: new Map(), domain$, assignment$ };
      buckets.set(key, bucket);
    }
    return bucket;
  }

  function recompute(bucket: KeyBucket): void {
    bucket.domain$.next(unionDomain(bucket.contributors.values()));
  }

  return {
    add(key, values) {
      const handle: ColorScaleHandle = { [COLOR_SCALE_HANDLE]: true, key };
      const bucket = bucketFor(key);
      bucket.contributors.set(handle, values);
      recompute(bucket);
      return handle;
    },
    update(handle, values) {
      const bucket = buckets.get(handle.key);
      if (!bucket || !bucket.contributors.has(handle)) {
        return;
      }
      bucket.contributors.set(handle, values);
      recompute(bucket);
    },
    remove(handle) {
      const bucket = buckets.get(handle.key);
      if (!bucket || !bucket.contributors.delete(handle)) {
        return;
      }
      recompute(bucket);
    },
    assignment$(key) {
      return bucketFor(key).assignment$;
    },
  };
}
