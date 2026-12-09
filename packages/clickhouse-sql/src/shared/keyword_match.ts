import { T } from '../../artifacts/tokens.ts';
import type { TokenStream } from './lexer.ts';

/**
 * Case-insensitive keyword matching over a token stream.
 *
 * @module
 */

const UPPER_A = 65;
const UPPER_Z = 90;
const LOWER_A = 97;
const LOWER_Z = 122;

function upper(code: number): number {
  return code >= LOWER_A && code <= LOWER_Z ? code - 32 : code;
}

/**
 * Returns whether token `index` matches an uppercase ASCII keyword.
 */
export function tokenIsWord(
  source: string,
  stream: TokenStream,
  index: number,
  word: string,
): boolean {
  if (stream.kinds[index] !== T.BareWord) {
    return false;
  }
  const start = stream.starts[index]!;
  const end = stream.ends[index]!;
  if (end - start !== word.length) {
    return false;
  }
  for (let i = 0; i < word.length; i++) {
    if (upper(source.charCodeAt(start + i)) !== word.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/**
 * A key combining a bare word's first letter and length, for bucketing keyword
 * candidates without building the word. Returns -1 when the token cannot be a
 * keyword.
 */
export function wordKey(source: string, stream: TokenStream, index: number): number {
  if (stream.kinds[index] !== T.BareWord) {
    return -1;
  }
  const start = stream.starts[index]!;
  const length = stream.ends[index]! - start;
  if (length > 255) {
    return -1;
  }
  const first = upper(source.charCodeAt(start));
  if (first < UPPER_A || first > UPPER_Z) {
    return -1;
  }
  return (first << 8) | length;
}

/** The bucket key a keyword phrase's first word occupies. */
export function phraseKey(phrase: string): number {
  const space = phrase.indexOf(' ');
  const first = space === -1 ? phrase : phrase.slice(0, space);
  return (first.charCodeAt(0) << 8) | first.length;
}

/**
 * Match a whole keyword phrase (`NOT IN`, `IS NOT NULL`) starting at
 * significant token `index`. Returns the number of tokens matched, or 0.
 */
export function matchPhrase(
  source: string,
  stream: TokenStream,
  significant: Uint32Array,
  index: number,
  words: readonly string[],
): number {
  if (index + words.length > significant.length) {
    return 0;
  }
  for (let i = 0; i < words.length; i++) {
    if (!tokenIsWord(source, stream, significant[index + i]!, words[i]!)) {
      return 0;
    }
  }
  return words.length;
}
