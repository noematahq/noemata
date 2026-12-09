import type { InternedMark } from '@noemata/sql/interned_mark.ts';

/**
 * A node host whose entries hold instance nodes built on a frame store. The
 * host attaches itself to the store (`FrameStore.attachNodeHost`) for its
 * lifetime. The store keeps the attached hosts in a set, which a host leaves
 * at its disposal.
 */
export interface StoreNodeHost {
  /**
   * Retires the entries that the latest update of the store made stale. The
   * store calls it at each update that changed a frame file, after it
   * retired its own entries. Returns whether an owner left the host since
   * the previous call: the host disposed an instance at an update, at an
   * eviction or at the release of the last lease on a retired entry, or a
   * hosted node dropped a kept value (`NodeHost.keptValueDropped`).
   */
  storeUpdated(): boolean;
  /**
   * Passes the instance node of each entry that is not disposed to `mark`:
   * the entries in service, the retired entries with an open lease, and the
   * instances that the host leased without keeping them.
   */
  markEntries(mark: InternedMark): void;
}
