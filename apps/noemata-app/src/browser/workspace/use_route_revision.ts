import { useCallback, useSyncExternalStore } from 'react';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';

/**
 * Subscribes to a {@link FrameStore} and returns the revision of the route
 * `routeId`. The value changes only when *that route's* own dependencies change
 * (the documents it renders, a frame they reference, or a templates file they
 * pull in), so an unrelated frame changing does not force a re-resolve — the
 * consumer half of frame HMR.
 *
 * `routeId` is `undefined` until the consumer has resolved a route (the
 * `routeId` comes from `resolveView`); the revision is `0` in that window.
 */
export function useRouteRevision(frameStore: FrameStore, routeId: string | undefined): number {
  const subscribe = useCallback(
    (onStoreChange: () => void) => frameStore.subscribe(onStoreChange),
    [frameStore],
  );
  const getSnapshot = useCallback(
    () => (routeId === undefined ? 0 : frameStore.getRouteRevision(routeId)),
    [frameStore, routeId],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}
