import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { resolveRelativeTimerange } from '@noemata/std/timerange/timerange_utils.ts';

/**
 * The time window the catalog bounds parameterized-instance expansion to.
 *
 * A {@link Timerange} — a relative one (e.g. "last 15 minutes") re-resolves
 * against the current wall-clock at each search, so the window tracks "now" as
 * the user types; an absolute one is used verbatim. `'unbounded'` applies no
 * time filter (the "search further" escape hatch). Tables without a timestamp
 * expression are never time-filtered regardless.
 */
export type CatalogTimeBound = Timerange | 'unbounded';

/** The catalog's default expansion window: the last hour. */
export const DEFAULT_CATALOG_TIME_BOUND: CatalogTimeBound = resolveRelativeTimerange(
  { value: -1, unit: 'hours' },
  'now',
);

export interface FrameSearchOptions {
  /**
   * Cancels the search — required because expansion runs DB value lookups that
   * must be abortable when a keystroke supersedes the query. Callers without a
   * natural signal can pass `new AbortController().signal`.
   */
  signal: AbortSignal;

  /**
   * Bounds parameterized-instance expansion to a time window. Defaults to
   * {@link DEFAULT_CATALOG_TIME_BOUND} when omitted.
   */
  timeBound?: CatalogTimeBound;
}

/** A route listed in navigation, with its page title and icon. */
export interface NavigableEntry {
  id: string;
  /**
   * Raw (un-substituted) title of the page document at {@link id} — what search
   * and the navigation list this route under. A page names its own route, so
   * the frame beneath it is never read to build a listing.
   */
  title: string;
  /**
   * `icon` of the page document at {@link id}, with file paths given as
   * workspace paths; a section has none.
   */
  icon?: IconSource;
}

/** A searchable route with the view source used to expand its parameterized instances. */
export interface FrameEntry extends NavigableEntry {
  /**
   * The frame whose view this entry renders against. Equal to
   * {@link id} for a frame entry; for a page entry it is the page's view-source
   * frame (the nearest frame in its route chain), so parameterized-instance
   * expansion compiles and enumerates the right view.
   */
  viewSourceId: string;
  params?: Record<string, string>;
}

/** One emission of the catalog's streamed search (`FrameCatalog.search$`). */
export interface FrameSearchEmission {
  /** The matches so far — cumulative and append-only across emissions. */
  entries: FrameEntry[];
  /**
   * Parameterized-expansion lookups are still outstanding for this query —
   * more entries may append. The final emission settles this to `false`.
   */
  pending: boolean;
}
