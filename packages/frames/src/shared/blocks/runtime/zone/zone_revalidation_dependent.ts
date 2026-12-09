import type { RevalidationDependent } from '../context/entry_revalidation.ts';
import type { BlockRuntimeZone } from './zone.ts';

/**
 * A dependent that holds a blocking task on `zone` for each execution it is
 * told about, so the owning block suspends over its stale output until the
 * execution finishes.
 */
export function zoneRevalidationDependent(zone: BlockRuntimeZone): RevalidationDependent {
  return {
    revalidate(finished) {
      void zone.run(() => finished, { blocking: true });
    },
  };
}
