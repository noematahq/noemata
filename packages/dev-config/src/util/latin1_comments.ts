import { parse } from 'acorn';

/** Matches a UTF-16 code unit above U+00FF, including each half of a surrogate pair. */
const NON_LATIN1 = /[\u0100-\uffff]/;
const EACH_NON_LATIN1 = new RegExp(NON_LATIN1.source, 'g');

/** A legal comment as esbuild keeps it: `//!` or `/*!`, or one containing `@license` or `@preserve`. */
function isLegalComment(text: string): boolean {
  return text.startsWith('!') || text.includes('@license') || text.includes('@preserve');
}

/**
 * Returns `source` with every UTF-16 code unit above U+00FF inside a comment
 * replaced by `?`. Code outside comments and legal comments, such as license
 * notices, are unchanged.
 *
 * V8 stores a script's source text with one byte per character only when every
 * character is in Latin-1; otherwise the whole text takes two bytes per
 * character. esbuild escapes non-ASCII characters in strings and identifiers,
 * but it keeps comments on class members and object properties verbatim, so a
 * single em dash in such a comment doubles the memory of its chunk's source.
 *
 * Each replacement keeps the comment's length in UTF-16 code units, so the
 * columns in the bundle's source maps stay valid.
 */
export function latin1Comments(source: string): string {
  if (!NON_LATIN1.test(source)) {
    return source;
  }
  const comments: { start: number; end: number }[] = [];
  parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    allowHashBang: true,
    onComment: (_block, text, start, end) => {
      if (NON_LATIN1.test(text) && !isLegalComment(text)) {
        comments.push({ start, end });
      }
    },
  });
  let result = '';
  let copied = 0;
  for (const { start, end } of comments) {
    result += source.slice(copied, start) + source.slice(start, end).replace(EACH_NON_LATIN1, '?');
    copied = end;
  }
  return result + source.slice(copied);
}
