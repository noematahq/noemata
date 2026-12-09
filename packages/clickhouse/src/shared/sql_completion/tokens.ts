import type { CHTokenName } from '@noemata/clickhouse-sql/artifacts/tokens.ts';
import { tokensUntilError, type SQLToken } from '@noemata/clickhouse-sql/tokens.ts';

/**
 * A token in the classifier's vocabulary: a keyword's own name (`SELECT`,
 * `FROM`, `AS`), `VAR` for any other bare word, a short name for the
 * punctuation the classifier keys on (`L_PAREN`, `COMMA`, `EQ`, …), and the
 * lexer's own kind name for everything else.
 *
 * The lexer reports every unquoted word as `BareWord`; whether it is a keyword
 * is decided here, by {@link KEYWORDS}, so the classifier can branch on the
 * name. The lexer is permissive — it returns useful tokens even when the SQL
 * is syntactically incomplete (`SELECT id F`) — which is what makes a
 * tokenizer-driven heuristic viable in the first place.
 */
export interface CompletionToken {
  type: string;
  /** The source text: quotes and escapes included for a string or a quoted identifier. */
  text: string;
  start: number;
  end: number;
}

/**
 * The bare words the classifier reads as keywords rather than identifiers.
 * Every keyword name `classify.ts` branches on is here, plus the clause words
 * that must never be taken for a column at the cursor (`ORDER BY x DESC‸`
 * is not a prefix search for `DESC`).
 */
const KEYWORDS: ReadonlySet<string> = new Set([
  'ALL',
  'ALTER',
  'AND',
  'ANTI',
  'ANY',
  'ARRAY',
  'AS',
  'ASC',
  'ASOF',
  'BETWEEN',
  'BY',
  'CASE',
  'CAST',
  'COLLATE',
  'CREATE',
  'CROSS',
  'CUBE',
  'DATABASE',
  'DEFAULT',
  'DESC',
  'DESCRIBE',
  'DICTIONARY',
  'DISTINCT',
  'DROP',
  'ELSE',
  'END',
  'EXCEPT',
  'EXISTS',
  'EXPLAIN',
  'FALSE',
  'FILL',
  'FINAL',
  'FIRST',
  'FORMAT',
  'FROM',
  'FULL',
  'GLOBAL',
  'GROUP',
  'GROUPS',
  'HAVING',
  'IN',
  'INNER',
  'INSERT',
  'INTERPOLATE',
  'INTERSECT',
  'INTERVAL',
  'INTO',
  'IS',
  'JOIN',
  'LAST',
  'LEFT',
  'ILIKE',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'NULLS',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'OVER',
  'PARTITION',
  'PASTE',
  'PREWHERE',
  'QUALIFY',
  'RANGE',
  'RIGHT',
  'ROLLUP',
  'ROWS',
  'SAMPLE',
  'SELECT',
  'SEMI',
  'SETTINGS',
  'SHOW',
  'SYSTEM',
  'TABLE',
  'THEN',
  'TIES',
  'TOTALS',
  'TRUE',
  'TRUNCATE',
  'UNION',
  'USING',
  'VIEW',
  'WHEN',
  'WHERE',
  'WINDOW',
  'WITH',
]);

/** The lexer kinds the classifier keys on, under the short names it uses. */
const PUNCTUATION: Partial<Record<CHTokenName, string>> = {
  OpeningRoundBracket: 'L_PAREN',
  ClosingRoundBracket: 'R_PAREN',
  Comma: 'COMMA',
  Dot: 'DOT',
  Equals: 'EQ',
  NotEquals: 'NEQ',
  Less: 'LT',
  Greater: 'GT',
  LessOrEquals: 'LTE',
  GreaterOrEquals: 'GTE',
  Arrow: 'ARROW',
  Semicolon: 'SEMICOLON',
  StringLiteral: 'STRING',
  Number: 'NUMBER',
};

/** The classifier's tokens up to the first lexer error, and where that error starts. */
export interface CompletionTokenStream {
  tokens: CompletionToken[];
  /** Offset of the first lexer error (an unterminated quote); `undefined` when the text lexes whole. */
  error: number | undefined;
}

/**
 * Tokenize ClickHouse SQL into the classifier's vocabulary, up to the first
 * lexer error. The classifier reads the tokens before the cursor, so an
 * error after it (a string still open further down the statement) leaves
 * usable tokens; the caller falls back to permissive suggestions only when
 * the error precedes the cursor.
 */
export function tokenizeSQL(sql: string): CompletionTokenStream {
  const { tokens: stream, error } = tokensUntilError(sql);
  return { tokens: stream.map(toCompletionToken), error };
}

function toCompletionToken(token: SQLToken): CompletionToken {
  return { type: completionType(token), text: token.text, start: token.start, end: token.end };
}

function completionType(token: SQLToken): string {
  if (token.kind === 'BareWord') {
    const upper = token.text.toUpperCase();
    return KEYWORDS.has(upper) ? upper : 'VAR';
  }
  if (token.kind === 'QuotedIdentifier') {
    return token.text.startsWith('`') ? 'BT_STRING' : 'QUOTED_IDENTIFIER';
  }
  return PUNCTUATION[token.kind] ?? token.kind;
}

/**
 * Word characters at a given offset.
 *
 * Returns `{ text, start, end }` where `[start, end)` is the contiguous run
 * of identifier characters around `position`. Mirrors Monaco's word semantics
 * so the editor and the classifier agree on what to replace.
 *
 * Result is the empty word at `position` when the cursor is not on / adjacent
 * to identifier characters.
 */
export function wordAtPosition(
  sql: string,
  position: number,
): { text: string; start: number; end: number } {
  const clamped = Math.max(0, Math.min(sql.length, position));
  let start = clamped;
  while (start > 0 && isWordChar(sql.charCodeAt(start - 1))) {
    start--;
  }
  let end = clamped;
  while (end < sql.length && isWordChar(sql.charCodeAt(end))) {
    end++;
  }
  return { text: sql.slice(start, end), start, end };
}

function isWordChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) || // a-z
    code === 0x5f // _
  );
}

/**
 * The token whose word the cursor sits in (or null if the cursor isn't on a
 * word). Tokens we treat as "word tokens" are identifier-like.
 *
 * The cursor at the end of an identifier (e.g. `SELECT id‸`) returns that
 * identifier — so prefix filtering can drop the typed text.
 */
export function findWordToken(
  tokens: readonly CompletionToken[],
  position: number,
): CompletionToken | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (!isWordTokenType(t.type)) {
      continue;
    }
    if (t.start <= position && position <= t.end) {
      return t;
    }
    if (t.end < position) {
      return null;
    }
  }
  return null;
}

/**
 * The last token strictly before the cursor (and before the current word,
 * if one is present). This is the anchor for classifying the position —
 * "what comes before us?".
 */
export function findPrecedingToken(
  tokens: readonly CompletionToken[],
  position: number,
  wordToken: CompletionToken | null,
): CompletionToken | null {
  const boundary = wordToken ? wordToken.start : position;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.end <= boundary) {
      return t;
    }
  }
  return null;
}

/**
 * True if a token type can stand in for a SQL identifier.
 *
 * `VAR` is any unquoted word that is not a keyword (a would-be function name
 * like `count` included). Quoted identifiers come back as `QUOTED_IDENTIFIER`
 * or `BT_STRING`; they are kept out of the "word" set because the cursor
 * inside a quoted name is a different beast.
 */
function isWordTokenType(type: string): boolean {
  return type === 'VAR';
}
