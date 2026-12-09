import { describe, expect, it } from 'vitest';
import { hashBytes128, murmurHash3x86_128 } from './murmur_hash3.ts';

/** The words of `hash` as the little-endian bytes the reference implementation writes. */
function bytesOf(hash: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(hash.length * 4);
  const view = new DataView(bytes.buffer);
  hash.forEach((part, index) => view.setUint32(index * 4, part, true));
  return bytes;
}

describe('murmurHash3x86_128', () => {
  it('matches the SMHasher verification value of the reference implementation', () => {
    // SMHasher hashes the first i bytes of 0, 1, 2, … with seed 256 - i, then hashes the hashes.
    const key = new Uint8Array(256);
    const hashes = new Uint8Array(16 * 256);
    for (let i = 0; i < 256; i++) {
      key[i] = i;
      hashes.set(bytesOf(murmurHash3x86_128(key, i, 256 - i)), i * 16);
    }
    const final = bytesOf(murmurHash3x86_128(hashes));
    expect(new DataView(final.buffer).getUint32(0, true)).toBe(0xb3ece62a);
  });
});

/** The reference hexadecimal form of the hash of `bytes`. */
function referenceHex(bytes: Uint8Array): string {
  return [...murmurHash3x86_128(bytes)].map((part) => part.toString(16).padStart(8, '0')).join('');
}

describe('hashBytes128', () => {
  it('hashes the bytes between start and end', () => {
    const bytes = new TextEncoder().encode("prefix Attributes['naïve'] = ✓ suffix");
    const start = 'prefix '.length;
    const end = bytes.length - ' suffix'.length;
    expect({
      empty: hashBytes128(bytes, 3, 3),
      range: hashBytes128(bytes, start, end) === referenceHex(bytes.subarray(start, end)),
    }).toEqual({ empty: '0'.repeat(32), range: true });
  });

  it('formats each hash word as eight hexadecimal digits', () => {
    const encoder = new TextEncoder();
    const mismatches = Array.from({ length: 2000 }, (_, index) =>
      encoder.encode(`{"literal":{"value":${index}}}`),
    ).filter((bytes) => hashBytes128(bytes, 0, bytes.length) !== referenceHex(bytes));
    expect(mismatches).toEqual([]);
  });
});
