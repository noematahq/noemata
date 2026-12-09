const SURROGATES = /[\ud800-\udfff]/;

/**
 * Compares two strings by their UTF-8 byte sequences without encoding them.
 * Returns a number whose sign matches the lexicographic comparison of the
 * `TextEncoder` encodings of `a` and `b`.
 *
 * UTF-8 byte order equals code point order, so the strings are compared by
 * code point. A lone surrogate compares as U+FFFD, the character
 * `TextEncoder` writes for it.
 */
export function compareUTF8(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  // UTF-16 and UTF-8 order agree when neither string contains surrogate code units.
  if (!SURROGATES.test(a) && !SURROGATES.test(b)) {
    return a < b ? -1 : 1;
  }
  const length = Math.min(a.length, b.length);
  let index = 0;
  while (index < length) {
    const unitA = a.charCodeAt(index);
    const unitB = b.charCodeAt(index);
    if (unitA === unitB && (unitA < 0xd800 || unitA > 0xdfff)) {
      index += 1;
      continue;
    }
    const pointA = codePointAt(a, index, unitA);
    const pointB = codePointAt(b, index, unitB);
    if (pointA !== pointB) {
      return pointA - pointB;
    }
    // Equal code points have equal widths: a pair is above U+FFFF and a lone surrogate is U+FFFD.
    index += pointA > 0xffff ? 2 : 1;
  }
  if (index < a.length) {
    return 1;
  }
  return index < b.length ? -1 : 0;
}

/** Returns the code point at `index`; a lone surrogate is U+FFFD. */
function codePointAt(text: string, index: number, unit: number): number {
  if (unit < 0xd800 || unit > 0xdfff) {
    return unit;
  }
  if (unit <= 0xdbff && index + 1 < text.length) {
    const low = text.charCodeAt(index + 1);
    if (low >= 0xdc00 && low <= 0xdfff) {
      return ((unit - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
    }
  }
  return 0xfffd;
}
