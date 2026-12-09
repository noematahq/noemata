import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';

/** Encodes `value` as brotli-compressed, base64-encoded JSON. */
export function encodeCompressedJSON(value: unknown): string {
  return brotliCompressSync(Buffer.from(JSON.stringify(value))).toString('base64');
}

/** Decodes a value that {@link encodeCompressedJSON} encoded. */
export function decodeCompressedJSON<T>(encoded: string): T {
  return JSON.parse(brotliDecompressSync(Buffer.from(encoded, 'base64')).toString('utf8'));
}
