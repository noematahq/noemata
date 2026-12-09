import { CH_TOKEN_NAMES, T } from '../../artifacts/tokens.ts';
import type { CHTokenName } from '../../artifacts/tokens.ts';
import { isErrorToken, isSignificant, tokenize } from './lexer.ts';

/**
 * The token stream in the shape a consumer that never parses wants: one
 * object per significant token, named by ClickHouse's own token kind, with
 * its source text and span. Completion runs on incomplete text, and a
 * placeholder scan runs on fragments; both need tokens, not a tree.
 *
 * @module
 */

export interface SQLToken {
  /** ClickHouse's token kind: `BareWord`, `StringLiteral`, `OpeningRoundBracket`, … */
  kind: CHTokenName;
  /** The source text, quotes and escapes included. */
  text: string;
  /** Inclusive start offset, in UTF-16 code units. */
  start: number;
  /** Exclusive end offset. */
  end: number;
}

/**
 * The significant tokens of `sql`, comments and whitespace dropped, or
 * `null` when the lexer hit an error such as an unterminated quote. A
 * consumer takes `null` as "do not trust this text": keep every expression
 * rather than prune against it, widen a suggestion rather than narrow it.
 */
export function tokens(sql: string): SQLToken[] | null {
  const { tokens: out, error } = tokensUntilError(sql);
  return error === undefined ? out : null;
}

/**
 * The significant tokens of `sql` up to the first lexer error, and the
 * offset that error starts at (`undefined` when the whole text lexes). For a
 * consumer that reads only part of the text, such as completion at a cursor,
 * an error past the part it reads is no reason to distrust it.
 */
export function tokensUntilError(sql: string): { tokens: SQLToken[]; error: number | undefined } {
  const stream = tokenize(sql);
  const out: SQLToken[] = [];
  for (let i = 0; i < stream.count; i++) {
    const kind = stream.kinds[i]!;
    if (isErrorToken(kind)) {
      return { tokens: out, error: stream.starts[i]! };
    }
    if (!isSignificant(kind) || kind === T.EndOfStream) {
      continue;
    }
    const start = stream.starts[i]!;
    const end = stream.ends[i]!;
    out.push({ kind: CH_TOKEN_NAMES[kind]!, text: sql.slice(start, end), start, end });
  }
  return { tokens: out, error: undefined };
}

/** Does the token spell `word`, case-insensitively, as a bare word? */
export function isWord(token: SQLToken, word: string): boolean {
  return token.kind === 'BareWord' && token.text.toUpperCase() === word.toUpperCase();
}
