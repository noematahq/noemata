import { T } from '../../artifacts/tokens.ts';
import { isErrorToken, isSignificant, tokenize } from './lexer.ts';

/** One item of a call list: a name, with arguments when the item has parentheses. */
export interface CallListItem {
  name: string;
  /** The text between the item's parentheses, or `null` for an item without parentheses. */
  arguments: string | null;
  /** The item as written. */
  text: string;
}

/** The items of a call list, or the first offset that is not part of one. */
export type CallListSyntax =
  { items: CallListItem[] } | { failure: { reason: string; offset: number } };

/**
 * Reads `text` as a comma-separated list of names with optional parenthesized
 * arguments, such as the codec list `Delta(8), ZSTD(1)` or the index type
 * `bloom_filter(0.01)`. The arguments of an item are checked for balanced
 * brackets and closed quotes only.
 */
export function parseCallList(text: string): CallListSyntax {
  const tokens = tokenize(text);
  const significant: number[] = [];
  for (let i = 0; i < tokens.count; i++) {
    const kind = tokens.kinds[i]!;
    if (isErrorToken(kind)) {
      return { failure: { reason: 'unreadable token', offset: tokens.starts[i]! } };
    }
    if (kind === T.EndOfStream) {
      break;
    }
    if (isSignificant(kind)) {
      significant.push(i);
    }
  }
  const failure = (reason: string, position: number): CallListSyntax => ({
    failure: {
      reason,
      offset: position < significant.length ? tokens.starts[significant[position]!]! : text.length,
    },
  });
  const kindAt = (position: number): number | undefined =>
    position < significant.length ? tokens.kinds[significant[position]!] : undefined;
  const items: CallListItem[] = [];
  let position = 0;
  for (;;) {
    if (kindAt(position) !== T.BareWord) {
      return failure('expected a name', position);
    }
    const nameToken = significant[position]!;
    const name = text.slice(tokens.starts[nameToken]!, tokens.ends[nameToken]!);
    let end = tokens.ends[nameToken]!;
    let args: string | null = null;
    position++;
    if (kindAt(position) === T.OpeningRoundBracket) {
      const open = position;
      const closers: number[] = [];
      do {
        const kind = kindAt(position);
        if (kind === undefined) {
          return failure('expected )', position);
        }
        const closer = CLOSERS.get(kind);
        if (closer !== undefined) {
          closers.push(closer);
        } else if (CLOSING.has(kind)) {
          if (closers.pop() !== kind) {
            return failure('unbalanced bracket', position);
          }
        }
        position++;
      } while (closers.length > 0);
      end = tokens.ends[significant[position - 1]!]!;
      args = text.slice(tokens.ends[significant[open]!]!, end - 1).trim();
    }
    items.push({ name, arguments: args, text: text.slice(tokens.starts[nameToken]!, end) });
    const next = kindAt(position);
    if (next === undefined) {
      return { items };
    }
    if (next !== T.Comma) {
      return failure('unexpected trailing input', position);
    }
    position++;
  }
}

/** The closing token of each opening bracket token. */
const CLOSERS: ReadonlyMap<number, number> = new Map([
  [T.OpeningRoundBracket, T.ClosingRoundBracket],
  [T.OpeningSquareBracket, T.ClosingSquareBracket],
  [T.OpeningCurlyBrace, T.ClosingCurlyBrace],
]);

const CLOSING: ReadonlySet<number> = new Set(CLOSERS.values());
