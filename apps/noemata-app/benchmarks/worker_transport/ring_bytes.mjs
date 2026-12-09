/**
 * A byte view over the records of a ring, for record codecs that copy strings.
 * Offsets match the ring's `view`.
 * @param {import('@noemata/workers/shared_record_ring.ts').SharedRecordRing} ring
 */
export function ringBytes(ring) {
  return new Uint8Array(ring.view.buffer, ring.view.byteOffset, ring.view.byteLength);
}
