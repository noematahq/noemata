import type { FrameStore } from '../store/frame_store.ts';

/** Resolves on the next notification of `store`. */
export function nextNotification(store: FrameStore): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(() => {
      unsubscribe();
      resolve();
    });
  });
}
