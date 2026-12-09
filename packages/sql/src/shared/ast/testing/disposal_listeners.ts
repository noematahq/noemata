import type { ASTRegion } from '../ast_region.ts';

/** What happened to the disposal listeners of a region since `countDisposalListeners` read it. */
export interface DisposalListenerCounts {
  /** The listeners that `ASTRegion.onDispose` added. */
  added: number;
  /** The listeners that their subscription removed. */
  removed: number;
  /** The listeners that the region called at its disposal. */
  called: number;
}

/**
 * Counts the disposal listeners of `region` from this call on. A holder
 * that ended before the region removed its listener, so the region calls
 * none for it.
 */
export function countDisposalListeners(region: ASTRegion): DisposalListenerCounts {
  const counts: DisposalListenerCounts = { added: 0, removed: 0, called: 0 };
  const onDispose = region.onDispose.bind(region);
  const counted: ASTRegion['onDispose'] = (listener) => {
    counts.added++;
    let subscribed = true;
    const subscription = onDispose(() => {
      counts.called++;
      listener();
    });
    return {
      [Symbol.dispose]: () => {
        if (subscribed) {
          subscribed = false;
          counts.removed++;
        }
        subscription[Symbol.dispose]();
      },
    };
  };
  region.onDispose = counted;
  return counts;
}
