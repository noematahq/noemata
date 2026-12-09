/** Number of grid tracks used by a progress block: prepend, bar, and append. */
export const PROGRESS_TRACK_COUNT = 3;

/** Returns the number of shared columns a block uses. */
export function blockTrackCount(type: string | undefined): number {
  return type === '@block/progress' ? PROGRESS_TRACK_COUNT : 1;
}
