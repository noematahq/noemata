import { describe, expect, test } from 'vitest';
import { compareUTF8 } from './in_memory_utf8_order.ts';

const encoder = new TextEncoder();

/** The reference order: a lexicographic comparison of the `TextEncoder` bytes. */
function compareEncoded(a: string, b: string): number {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    if (left[index] !== right[index]) {
      return left[index]! - right[index]!;
    }
  }
  return left.length - right.length;
}

/** Code units chosen to cover ASCII, two- and three-byte characters, U+E000–U+FFFF, and surrogates. */
const UNITS = [
  0x00, 0x41, 0x7a, 0x7f, 0x80, 0xe9, 0x7ff, 0x800, 0x4e2d, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff,
  0xe000, 0xfffd, 0xfffe, 0xffff,
];

/** A deterministic pseudo-random generator (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function generatedStrings(count: number): string[] {
  const next = random(7);
  const strings: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const length = Math.floor(next() * 5);
    let text = '';
    for (let unit = 0; unit < length; unit += 1) {
      const roll = next();
      text +=
        roll < 0.2
          ? String.fromCodePoint(0x10000 + Math.floor(next() * 0xfffff))
          : String.fromCharCode(UNITS[Math.floor(next() * UNITS.length)]!);
    }
    strings.push(text);
  }
  return strings;
}

describe('compareUTF8', () => {
  test('orders generated strings like their UTF-8 bytes', () => {
    const strings = generatedStrings(400);
    const mismatches: string[] = [];
    for (const a of strings) {
      for (const b of strings) {
        if (Math.sign(compareUTF8(a, b)) !== Math.sign(compareEncoded(a, b))) {
          mismatches.push(`${JSON.stringify(a)} ${JSON.stringify(b)}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  test.each([
    ['astral against U+E000–U+FFFF', '\u{1f600}', '￿'],
    ['lone high surrogate against U+FFFD', '\ud800', '�'],
    ['lone low surrogate against U+FFFD', '\udc00', '�'],
    ['lone high surrogate against a pair', '\ud800x', '𐀀'],
    ['pair against its high surrogate at the end', '😀', '\ud83d'],
    ['prefix', 'ab', 'abc'],
    ['equal', 'abc', 'abc'],
    ['empty', '', ''],
    ['empty against non-empty', '', 'a'],
    ['BMP strings with a common prefix', 'service-é', 'service-中'],
    ['embedded NUL', 'service-\0a', 'service-\0b'],
    ['distinct surrogates with equal encodings', '\ud800', '\udfff'],
    ['surrogate after a long common prefix', 'a'.repeat(128) + '𐀀', 'a'.repeat(128) + '\ue000'],
  ])('%s', (_name, a, b) => {
    expect([Math.sign(compareUTF8(a, b)), Math.sign(compareUTF8(b, a))]).toEqual([
      Math.sign(compareEncoded(a, b)),
      Math.sign(compareEncoded(b, a)),
    ]);
  });
});
