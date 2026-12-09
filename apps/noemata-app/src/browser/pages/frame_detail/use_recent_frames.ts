import { useCallback } from 'react';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import { RECENT_FRAMES_KEY, type RecentFrame, addRecentFrame } from './recent_frames.ts';

export interface UseRecentFrames {
  /** Most-recent-first list of opened frames. */
  recents: RecentFrame[];
  /**
   * Record `frameId` (with its display `title`) as just-opened: it
   * moves to the front of the list, refreshing its timestamp, and the list is
   * capped. Stable across renders, so it is safe in an effect's dependency list.
   */
  record: (entry: Pick<RecentFrame, 'frameId' | 'title'>) => void;
}

/**
 * React access to the `localStorage`-backed recent frames list. Reads
 * stay in sync with writes from other tabs / hook instances via
 * {@link useLocalStorage}; {@link UseRecentFrames.record} stamps the
 * open time and folds the entry in through {@link addRecentFrame}.
 */
export function useRecentFrames(): UseRecentFrames {
  const [recents, setRecents] = useLocalStorage<RecentFrame[]>(RECENT_FRAMES_KEY, () => []);

  const record = useCallback(
    (entry: Pick<RecentFrame, 'frameId' | 'title'>) => {
      const openedAt = Date.now();
      setRecents((prev) => addRecentFrame(prev, { ...entry, openedAt }));
    },
    [setRecents],
  );

  return { recents, record };
}
