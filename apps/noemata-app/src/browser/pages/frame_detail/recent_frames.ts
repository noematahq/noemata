/**
 * Most-recently-opened frames, persisted in `localStorage` so the frames home
 * page can offer quick re-entry. Each entry identifies a frame by its frame ID
 * ({@link RecentFrame.frameId}) plus a display title captured at open time — the href is rebuilt from the id
 * via `buildFrameHref`, so volatile query state (e.g. timerange) is not pinned.
 */

/** `localStorage` key under which the recent frames are stored. */
export const RECENT_FRAMES_KEY = 'noemata.recentFrames';

/** Upper bound on how many recent frames are retained. */
export const MAX_RECENT_FRAMES = 8;

export interface RecentFrame {
  /** Frame ID of the opened frame. */
  frameId: string;
  /** Rendered frame title at open time, used as the display label. */
  title: string;
  /** Epoch milliseconds of the most recent open. */
  openedAt: number;
}

/**
 * Returns a new list with `entry` recorded as the most recent instance:
 * any existing entry for the same `frameId` is dropped (so the title
 * and timestamp refresh), the entry is unshifted to the front, and the list is
 * capped at {@link MAX_RECENT_FRAMES}. Pure — `current` is not mutated.
 */
export function addRecentFrame(current: readonly RecentFrame[], entry: RecentFrame): RecentFrame[] {
  const rest = current.filter((item) => item.frameId !== entry.frameId);
  return [entry, ...rest].slice(0, MAX_RECENT_FRAMES);
}
