import type { Rand } from '../rand/rand.ts';

const HEX = '0123456789abcdef';

/**
 * Render a 32-bit unsigned integer as 8 lowercase hex chars. Avoids
 * `.toString(16)` + `.padStart()` (string-format heavyweight) by indexing
 * a 16-char lookup table per nibble.
 */
function u32ToHex8(n: number): string {
  return (
    HEX[(n >>> 28) & 0xf] +
    HEX[(n >>> 24) & 0xf] +
    HEX[(n >>> 20) & 0xf] +
    HEX[(n >>> 16) & 0xf] +
    HEX[(n >>> 12) & 0xf] +
    HEX[(n >>> 8) & 0xf] +
    HEX[(n >>> 4) & 0xf] +
    HEX[n & 0xf]
  );
}

/**
 * 16 random bytes as 32-char lowercase hex. Hot path: four `next32` draws
 * (using full 32 bits each), then four LUT-based hex conversions. No
 * intermediate Uint8Array allocation.
 */
export function generateTraceId(rand: Rand): string {
  const a = rand.next32();
  const b = rand.next32();
  const c = rand.next32();
  const d = rand.next32();
  return u32ToHex8(a) + u32ToHex8(b) + u32ToHex8(c) + u32ToHex8(d);
}

/** 8 random bytes as 16-char lowercase hex. See `generateTraceId`. */
export function generateSpanId(rand: Rand): string {
  const a = rand.next32();
  const b = rand.next32();
  return u32ToHex8(a) + u32ToHex8(b);
}
