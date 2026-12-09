const C1 = 0x239b961b;
const C2 = 0xab0e9789;
const C3 = 0x38b34ae5;
const C4 = 0xa1e38b93;

/** The character code of each hexadecimal digit. */
const HEX_DIGITS = Array.from('0123456789abcdef', (digit) => digit.charCodeAt(0));

/** The character codes of the 32 digits {@link hashBytes128} formats, written on each call. */
const HEX_CODES: number[] = new Array<number>(32).fill(0);

/** The four words of the last {@link hash128} call, read before the next call. */
const WORDS = new Uint32Array(4);

/** Writes the eight hexadecimal digits of `word` into {@link HEX_CODES} from `at`, most significant first. */
function writeHexWord(word: number, at: number): void {
  for (let shift = 28; shift >= 0; shift -= 4) {
    HEX_CODES[at++] = HEX_DIGITS[(word >>> shift) & 0xf]!;
  }
}

function rotl(x: number, r: number): number {
  return (x << r) | (x >>> (32 - r));
}

function fmix(h: number): number {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return h ^ (h >>> 16);
}

/** The little-endian 32-bit word of `bytes` at `at`. */
function word(bytes: Uint8Array, at: number): number {
  return bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24);
}

/**
 * MurmurHash3 x86_128 of the first `length` bytes of `bytes` with `seed`, as
 * four unsigned 32-bit words. The words are the four 32-bit outputs of the
 * reference implementation, in order.
 */
export function murmurHash3x86_128(
  bytes: Uint8Array,
  length: number = bytes.length,
  seed = 0,
): [number, number, number, number] {
  hash128(bytes, 0, length, seed, WORDS);
  return [WORDS[0]!, WORDS[1]!, WORDS[2]!, WORDS[3]!];
}

/** Writes the four words of the MurmurHash3 x86_128 of `bytes` from `start` up to `end` into `out`. */
function hash128(
  bytes: Uint8Array,
  start: number,
  end: number,
  seed: number,
  out: Uint32Array,
): void {
  const length = end - start;
  let h1 = seed | 0;
  let h2 = seed | 0;
  let h3 = seed | 0;
  let h4 = seed | 0;
  const blocks = start + length - (length % 16);
  for (let at = start; at < blocks; at += 16) {
    let k1 = word(bytes, at);
    let k2 = word(bytes, at + 4);
    let k3 = word(bytes, at + 8);
    let k4 = word(bytes, at + 12);
    k1 = Math.imul(rotl(Math.imul(k1, C1), 15), C2);
    h1 ^= k1;
    h1 = (Math.imul(rotl(h1, 19) + h2, 5) + 0x561ccd1b) | 0;
    k2 = Math.imul(rotl(Math.imul(k2, C2), 16), C3);
    h2 ^= k2;
    h2 = (Math.imul(rotl(h2, 17) + h3, 5) + 0x0bcaa747) | 0;
    k3 = Math.imul(rotl(Math.imul(k3, C3), 17), C4);
    h3 ^= k3;
    h3 = (Math.imul(rotl(h3, 15) + h4, 5) + 0x96cd1c35) | 0;
    k4 = Math.imul(rotl(Math.imul(k4, C4), 18), C1);
    h4 ^= k4;
    h4 = (Math.imul(rotl(h4, 13) + h1, 5) + 0x32ac3b17) | 0;
  }
  const tail = end - blocks;
  let k1 = 0;
  let k2 = 0;
  let k3 = 0;
  let k4 = 0;
  for (let index = tail - 1; index >= 0; index--) {
    const byte = bytes[blocks + index]! << ((index % 4) * 8);
    if (index >= 12) {
      k4 ^= byte;
    } else if (index >= 8) {
      k3 ^= byte;
    } else if (index >= 4) {
      k2 ^= byte;
    } else {
      k1 ^= byte;
    }
  }
  if (tail > 12) {
    h4 ^= Math.imul(rotl(Math.imul(k4, C4), 18), C1);
  }
  if (tail > 8) {
    h3 ^= Math.imul(rotl(Math.imul(k3, C3), 17), C4);
  }
  if (tail > 4) {
    h2 ^= Math.imul(rotl(Math.imul(k2, C2), 16), C3);
  }
  if (tail > 0) {
    h1 ^= Math.imul(rotl(Math.imul(k1, C1), 15), C2);
  }
  h1 ^= length;
  h2 ^= length;
  h3 ^= length;
  h4 ^= length;
  h1 = (h1 + h2 + h3 + h4) | 0;
  h2 = (h2 + h1) | 0;
  h3 = (h3 + h1) | 0;
  h4 = (h4 + h1) | 0;
  h1 = fmix(h1);
  h2 = fmix(h2);
  h3 = fmix(h3);
  h4 = fmix(h4);
  h1 = (h1 + h2 + h3 + h4) | 0;
  h2 = (h2 + h1) | 0;
  h3 = (h3 + h1) | 0;
  h4 = (h4 + h1) | 0;
  out[0] = h1;
  out[1] = h2;
  out[2] = h3;
  out[3] = h4;
}

/** Writes the four words of the MurmurHash3 x86_128 of `bytes` from `start` up to `end` into `out`. */
export function hashBytes128Into(
  bytes: Uint8Array,
  start: number,
  end: number,
  out: Uint32Array,
): void {
  hash128(bytes, start, end, 0, out);
}

/** The 32 hexadecimal digits of the four hash words of `words` from `at`, most significant digit first. */
export function hashWordsHex(words: ArrayLike<number>, at: number): string {
  writeHexWord(words[at]!, 0);
  writeHexWord(words[at + 1]!, 8);
  writeHexWord(words[at + 2]!, 16);
  writeHexWord(words[at + 3]!, 24);
  // One string from the digit codes, without the intermediate strings of concatenating words.
  return String.fromCharCode.apply(null, HEX_CODES);
}

/** MurmurHash3 x86_128 of `bytes` from `start` up to `end`, as 32 hexadecimal digits. */
export function hashBytes128(bytes: Uint8Array, start: number, end: number): string {
  hash128(bytes, start, end, 0, WORDS);
  return hashWordsHex(WORDS, 0);
}
