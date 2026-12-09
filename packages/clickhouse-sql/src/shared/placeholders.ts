import { T } from '../../artifacts/tokens.ts';
import type { ClickHouseRawPlaceholder } from './ast.ts';
import { isErrorToken, isSignificant, tokenize } from './lexer.ts';

/**
 * `{name:Type}` query parameters in SQL text, found by the lexer so a brace
 * inside a string literal or a comment is never one.
 *
 * @module
 */

/** One placeholder of scanned text; a `raw` record of a fragment holds the placeholders of its text in this form. */
export type Placeholder = ClickHouseRawPlaceholder;

const NAME_SHAPE = /^[A-Za-z_]\w*$/;

/**
 * Every placeholder in `sql`, in source order. Text the lexer cannot read
 * yields no placeholders. A brace group that is not `{name:Type}` — the map
 * literal a setting may take — is skipped.
 */
export function scanPlaceholders(sql: string): Placeholder[] {
  if (!sql.includes('{')) {
    return [];
  }
  const stream = tokenize(sql);
  const kinds: number[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < stream.count; i++) {
    const kind = stream.kinds[i]!;
    if (isErrorToken(kind)) {
      return [];
    }
    if (isSignificant(kind) && kind !== T.EndOfStream) {
      kinds.push(kind);
      starts.push(stream.starts[i]!);
      ends.push(stream.ends[i]!);
    }
  }

  const placeholders: Placeholder[] = [];
  for (let i = 0; i < kinds.length; i++) {
    if (
      kinds[i] !== T.OpeningCurlyBrace ||
      kinds[i + 1] !== T.BareWord ||
      kinds[i + 2] !== T.Colon
    ) {
      continue;
    }
    const name = sql.slice(starts[i + 1], ends[i + 1]);
    if (!NAME_SHAPE.test(name)) {
      continue;
    }
    // The type runs to the closing brace; parentheses nest inside it.
    let depth = 0;
    let end = i + 3;
    while (end < kinds.length) {
      const kind = kinds[end]!;
      if (kind === T.ClosingCurlyBrace && depth === 0) {
        break;
      }
      if (kind === T.OpeningRoundBracket) {
        depth++;
      } else if (kind === T.ClosingRoundBracket && --depth < 0) {
        break;
      }
      end++;
    }
    if (end >= kinds.length || kinds[end] !== T.ClosingCurlyBrace || end === i + 3) {
      continue;
    }
    placeholders.push({
      name,
      type: sql.slice(starts[i + 3], ends[end - 1]),
      start: starts[i]!,
      end: ends[end]!,
    });
    i = end;
  }
  return placeholders;
}
