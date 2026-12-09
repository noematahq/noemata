import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';

/** Notifies subscribers when files at the listed paths may have changed. */
export interface PathChangeSource {
  subscribe(listener: (paths: readonly string[]) => void): Unsubscribe;
}
