/**
 * Whether this realm can allocate memory that its workers read in place: a
 * `SharedArrayBuffer` exists, and a browser page is cross-origin isolated.
 */
export function canShareMemory(): boolean {
  return (
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated)
  );
}
