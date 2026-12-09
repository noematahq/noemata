/** Convert a base64 string to a `Uint8Array`. */
export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** The byte count per `String.fromCharCode` call, which stays below engine argument limits. */
const CHUNK_SIZE = 0x8000;

/**
 * Convert a `Uint8Array` to a base64 string with padding. Node encodes with
 * `Buffer`, which is about 100 times faster than building a binary string
 * for `btoa`.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof Buffer === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE)));
  }
  return btoa(chunks.join(''));
}
