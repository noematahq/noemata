import type {
  CompletionKind,
  SQLCompletionContext,
  SQLSection,
} from '@noemata/db/sql_completion/completion_types.ts';
import { classify } from './classify.ts';
import {
  findPrecedingToken,
  findWordToken,
  tokenizeSQL,
  type CompletionTokenStream,
  wordAtPosition,
  type CompletionToken,
} from './tokens.ts';

/**
 * Internal classifier-only handle used by `createClickHouseLookups` to wire
 * the ClickHouse completion into the shared metadata adapter. Kept exported so tests
 * can drive the classifier in isolation, but consumers should go through
 * `DBViewMetadata.complete`.
 */
export interface ClickHouseAutocompletionProvider {
  classify(sql: string, position: number): SQLCompletionContext;
}

/**
 * Build a ClickHouse-flavored classifier.
 *
 * One instance per engine. The provider memoizes the last tokenize call:
 * Monaco/CodeMirror fire completion on cursor moves with an unchanged
 * buffer, and re-tokenizing the buffer for every keystroke
 * dominates the hot path. A single-entry cache (the same shape dt-sql-parser
 * uses via `_parsedInput`) keys on string identity first, then equality —
 * editors keep the model string stable across cursor-only events, so
 * identity hits cover the common case.
 */
export function createClickHouseAutocompletionProvider(): ClickHouseAutocompletionProvider {
  let cachedSQL: string | null = null;
  let cachedStream: CompletionTokenStream | null = null;

  function getTokens(sql: string, cursor: number): readonly CompletionToken[] | null {
    // Identity check (Monaco re-uses the same model string across cursor-
    // only events) then equality. String equality of multi-KB SQL is still
    // cheap relative to tokenizing it.
    if (cachedSQL !== sql || cachedStream === null) {
      cachedStream = tokenizeSQL(sql);
      cachedSQL = sql;
    }
    return usableTokens(cachedStream, cursor);
  }

  return {
    classify(sql: string, position: number): SQLCompletionContext {
      return computeContext(sql, position, getTokens);
    },
  };
}

/**
 * The tokens the classifier may read at `cursor`: every token before a lexer
 * error that starts at or after the cursor, or `null` when the error
 * precedes it, which the caller answers with permissive suggestions.
 */
function usableTokens(
  stream: CompletionTokenStream,
  cursor: number,
): readonly CompletionToken[] | null {
  return stream.error !== undefined && stream.error < cursor ? null : stream.tokens;
}

function computeContext(
  sql: string,
  position: number,
  getTokens: (sql: string, cursor: number) => readonly CompletionToken[] | null,
): SQLCompletionContext {
  const clamped = Math.max(0, Math.min(sql.length, position));

  // Suppress completion inside string literals / SQL comments, and find
  // the start of the statement containing the cursor in one pass. The
  // statement offset is used to bound tokenization to the current
  // statement — same trick `dt-sql-parser` uses via `splitInputBySymbolText`.
  const scan = scanSource(sql, clamped);

  if (scan.insideStringOrComment) {
    // A string literal opened in an `expr_value` position is the start
    // of a typed value, not opaque text — surface value suggestions
    // (filtered by what the user has typed inside the quotes) instead
    // of the keyword fallback used for comments and SELECT-list strings.
    if (scan.openStringStart !== undefined) {
      const valueCtx = tryStringValueContext(sql, clamped, scan);
      if (valueCtx !== null) {
        return valueCtx;
      }
    }
    return {
      suggest: ['keyword'],
      prefix: '',
      range: { start: clamped, end: clamped },
      scope: { tables: [], ctes: [] },
      debug: {
        section: 'string_literal',
        parenDepth: 0,
        previousTokenType: undefined,
        tokenizerFailed: false,
      },
    };
  }

  const offset = scan.lastStatementStart;
  const slicedSQL = offset === 0 ? sql : sql.slice(offset);
  const slicedCursor = clamped - offset;

  const tokens = getTokens(slicedSQL, slicedCursor);
  if (tokens === null) {
    return permissiveFallback(sql, clamped);
  }

  // `wordAtPosition` and the returned `range` stay in original coordinates;
  // only token lookups and the classifier walk see sliced offsets.
  const word = wordAtPosition(sql, clamped);
  const slicedLogicalCursor = (word.text.length > 0 ? word.start : clamped) - offset;
  const prefix = sql.slice(word.start, clamped);

  const wordToken = findWordToken(tokens, slicedCursor);
  const precedingToken = findPrecedingToken(tokens, slicedCursor, wordToken);

  const cls = classify(tokens, slicedLogicalCursor);

  // Prefer the surface token over the classifier's snapshot — at whitespace
  // positions the snapshot's `prev` can lag by one token.
  const prevType = precedingToken?.type ?? cls.previousTokenType;

  const suggest = decideSuggestions({
    section: cls.section,
    previousTokenType: prevType,
    penultimateTokenType: cls.penultimateTokenType,
    // Whether the cursor sits inside an identifier-shaped word.
    // Drives the post-LHS operator heuristic: only fire when the
    // user is past whitespace, not still typing a name.
    hasWordAtCursor: word.text.length > 0,
    parenDepth: cls.parenDepth,
  });

  return {
    suggest,
    prefix,
    range: { start: word.start, end: word.end },
    scope: cls.scope,
    debug: {
      section: cls.section,
      parenDepth: cls.parenDepth,
      previousTokenType: prevType,
      tokenizerFailed: false,
    },
  };
}

interface SourceScan {
  /**
   * True if the cursor sits inside an unclosed/spanning string literal or
   * comment. In that case `lastStatementStart` is best-effort; the caller
   * suppresses completion regardless.
   */
  insideStringOrComment: boolean;
  /**
   * Byte offset of the first character past the most recent `;` before the
   * cursor that lies outside any string or comment. `0` means "no
   * statement boundary precedes the cursor" — i.e. we operate on the whole
   * buffer.
   */
  lastStatementStart: number;
  /**
   * When the cursor sits inside a single-quoted string literal (not a
   * comment), the offset of the opening `'`. Set so the caller can
   * classify the LHS context that precedes the literal and surface
   * value suggestions for what the user is typing between the quotes.
   */
  openStringStart?: number;
  /**
   * Offset one past the closing `'` of the same literal, if the literal
   * is terminated. Undefined for unterminated strings — the caller uses
   * the cursor as the right edge of the replaceable span.
   */
  stringLiteralEnd?: number;
}

/**
 * Single linear pass over `sql[0..position)` that does two things:
 *
 *  1. Detects whether the cursor sits inside a string literal or a SQL
 *     comment — the tokenizer skips comments and refuses unterminated
 *     strings, so a self-contained source scan is simpler AND more robust
 *     than mixing the two.
 *  2. Tracks the most recent statement-terminating `;` outside any string
 *     or comment, so the caller can slice the SQL to only the current
 *     statement before tokenizing. The classifier already resets on
 *     SEMICOLON; slicing makes the work proportional to one statement and
 *     side-steps stale state from prior unbalanced parens that the
 *     SEMICOLON case can't fully undo (the stack itself isn't unwound).
 */
function scanSource(sql: string, position: number): SourceScan {
  let lastStatementStart = 0;
  let i = 0;
  while (i < position) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const commentEnd = end === -1 ? sql.length : end;
      if (position <= commentEnd) {
        return { insideStringOrComment: true, lastStatementStart };
      }
      i = commentEnd + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1 || position < end + 2) {
        return { insideStringOrComment: true, lastStatementStart };
      }
      i = end + 2;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '\\') {
          j += 2;
          continue;
        }
        if (sql[j] === "'") {
          break;
        }
        j++;
      }
      const closed = j < sql.length;
      if (!closed || position < j + 1) {
        return {
          insideStringOrComment: true,
          lastStatementStart,
          openStringStart: i,
          stringLiteralEnd: closed ? j + 1 : undefined,
        };
      }
      i = j + 1;
      continue;
    }
    if (ch === ';') {
      lastStatementStart = i + 1;
    }
    i++;
  }
  return { insideStringOrComment: false, lastStatementStart };
}

/**
 * When the cursor sits inside a string literal AND the surrounding
 * context is a value position (`col = '‸'`, `col LIKE 'fo‸o'`,
 * `col IN ('a‸')`), return value suggestions for the column on the LHS.
 *
 * Returns `null` when the context isn't a value position — the caller
 * falls back to the keyword stub used for comments and SELECT-list
 * strings, where suggestions don't apply.
 *
 * The classifier sees only the SQL up to (but not including) the
 * opening `'`. That gap is what allows the section/comparisonField
 * state to settle on the same values it would at `col = ‸` — the
 * literal itself contributes nothing to classification.
 */
function tryStringValueContext(
  sql: string,
  cursor: number,
  scan: SourceScan,
): SQLCompletionContext | null {
  const openStart = scan.openStringStart;
  if (openStart === undefined) {
    return null;
  }
  const offset = scan.lastStatementStart;
  const slicedSQL = sql.slice(offset, openStart);
  const tokens = usableTokens(tokenizeSQL(slicedSQL), slicedSQL.length);
  if (tokens === null) {
    return null;
  }

  const cls = classify(tokens, slicedSQL.length);
  if (cls.section !== 'expr_value') {
    return null;
  }

  // For a closed literal (`'hel‸lo'`) the replacement span covers the
  // whole literal so accepting a suggestion replaces the entire token,
  // not just the prefix. For an unterminated literal the cursor itself
  // is the right edge.
  //
  // `prefix` includes the opening `'` (matching the `range.start`
  // anchor) so editor-side label matching lines up with the quoted
  // labels (`'foo'`) the value source produces. The orchestrator
  // strips the leading `'` before passing the prefix to the value
  // lookup.
  const rangeEnd = scan.stringLiteralEnd ?? cursor;
  return {
    suggest: ['value'],
    prefix: sql.slice(openStart, cursor),
    range: { start: openStart, end: rangeEnd },
    scope: cls.scope,
    debug: {
      section: 'expr_value',
      parenDepth: cls.parenDepth,
      previousTokenType: cls.previousTokenType,
      tokenizerFailed: false,
    },
  };
}

/**
 * Tokenizer failed — return the most permissive non-empty result so the
 * editor still shows useful options. Prefix and range fall back to the word
 * at the cursor (which needs no tokenizer).
 */
function permissiveFallback(sql: string, position: number): SQLCompletionContext {
  const word = wordAtPosition(sql, position);
  return {
    suggest: ['column', 'function', 'aggregate', 'keyword', 'table', 'cte'],
    prefix: sql.slice(word.start, position),
    range: { start: word.start, end: word.end },
    scope: { tables: [], ctes: [] },
    debug: {
      section: 'expr',
      parenDepth: 0,
      previousTokenType: undefined,
      tokenizerFailed: true,
    },
  };
}

interface DecideInput {
  section: SQLSection;
  previousTokenType: string | undefined;
  penultimateTokenType: string | undefined;
  /**
   * True when the cursor sits on an identifier-shaped word the user
   * is in the middle of typing. Distinguishes `WHERE name ‸` (cursor
   * past a complete identifier, ready for an operator) from `WHERE
   * nam‸` (cursor mid-identifier, still completing the name) —
   * `previousTokenType` is `VAR` in both, but the suggestions should
   * differ.
   */
  hasWordAtCursor: boolean;
  /**
   * Paren depth at the cursor. Used by the post-LHS operator
   * heuristic in `expr_value`: at depth 0 (`col = 200 ‸`) the next
   * token is an operator; at depth > 0 (`col IN (200 ‸)`) it is a
   * comma or closing paren, so the operator suggestion would be
   * wrong.
   */
  parenDepth: number;
}

/**
/**
 * Token types that, when they immediately precede the cursor
 * outside a word boundary, mark the position as "complete LHS, expect
 * operator next". Captures bare identifiers, quoted identifiers,
 * literals, and the closing paren of a parenthesised sub-expression.
 *
 * NULL / TRUE / FALSE are NOT in this set — those terminate a whole
 * predicate (`col IS NULL`, `col = TRUE`), not just the LHS, so the
 * dedicated `PREDICATE_COMPLETE_TOKEN_TYPES` branch handles them and
 * emits `post_rhs_operator` (AND / OR) rather than the comparator set.
 */
const POST_LHS_TOKEN_TYPES: ReadonlySet<string> = new Set([
  'VAR',
  'QUOTED_IDENTIFIER',
  'NUMBER',
  'STRING',
  'BT_STRING',
  'R_PAREN',
]);

/**
 * Token types that close out an entire predicate on their own — the
 * `IS NULL` / `= TRUE` / `IS NOT FALSE` shapes. After one of these the
 * grammar only accepts a logical connective (AND / OR), never another
 * comparator, so the cursor surfaces `post_rhs_operator`.
 *
 * The classifier doesn't transition `IS NULL` to `expr_value` (NULL is
 * not a value-trigger), so the where/having section here is the only
 * signal we have to distinguish predicate-complete from mid-expression.
 */
const PREDICATE_COMPLETE_TOKEN_TYPES: ReadonlySet<string> = new Set(['NULL', 'TRUE', 'FALSE']);

/**
 * Sections where finding a value-producing token immediately before
 * the cursor implies the next token must be an operator-like one.
 *
 * Restricted to `where`, `having`, and `join_on` because those are the
 * sections where the grammar reliably rejects a follow-on
 * identifier/value. The generic `expr` section also covers CREATE
 * TABLE column lists (`(a UInt32, b ‸`), where the next token IS a
 * type/identifier — applying the operator rule there would be wrong.
 * `expr_value` is excluded for a different reason: inside `IN (‸)`
 * lists the next token after a value is a comma, not an operator.
 */
const POST_LHS_SECTIONS: ReadonlySet<SQLSection> = new Set<SQLSection>([
  'where',
  'having',
  'join_on',
]);

/**
 * Sections where a predicate-completing token (NULL / TRUE / FALSE) or
 * a complete RHS value implies the next token is a logical connective.
 */
const POST_RHS_SECTIONS: ReadonlySet<SQLSection> = new Set<SQLSection>([
  'where',
  'having',
  'join_on',
  'expr_value',
]);

/**
 * Pick the ranked list of suggestion kinds for a given section + immediate
 * context.
 *
 * Philosophy: when the position is unambiguous, return a tight list
 * (qualified columns produce just `['column']`). When it's ambiguous,
 * include all plausible kinds — the editor prefix-filters, so an extra
 * keyword in the list costs nothing if the user has already typed
 * something specific.
 */
function decideSuggestions(input: DecideInput): CompletionKind[] {
  const { section, previousTokenType, penultimateTokenType, hasWordAtCursor, parenDepth } = input;

  // Qualified column: cursor right after `qualifier.`.
  if (previousTokenType === 'DOT' && penultimateTokenType === 'VAR') {
    return ['column'];
  }

  // Post-predicate in a boolean position: the previous token closes
  // out a whole predicate on its own (`IS NULL`, `= TRUE`, `IS NOT
  // FALSE`). Only AND/OR are valid next — `post_lhs_operator` would
  // wrongly offer `=`/`IN`/etc. Restricted to parenDepth 0 so we
  // don't fire inside an `IN (TRUE, FALSE ‸)` list.
  if (
    !hasWordAtCursor &&
    parenDepth === 0 &&
    previousTokenType !== undefined &&
    PREDICATE_COMPLETE_TOKEN_TYPES.has(previousTokenType) &&
    POST_RHS_SECTIONS.has(section)
  ) {
    return ['post_rhs_operator'];
  }

  // Post-LHS in an expression position: the previous token completed
  // a sub-expression (identifier, literal, or `)`), the cursor sits
  // past whitespace, and the grammar's only valid next tokens are
  // operators that take a RHS — comparators, IN, LIKE, BETWEEN,
  // IS [NOT] NULL. Suggesting columns/functions here would produce
  // invalid pairs like `status_code another_column`.
  if (
    !hasWordAtCursor &&
    previousTokenType !== undefined &&
    POST_LHS_TOKEN_TYPES.has(previousTokenType) &&
    POST_LHS_SECTIONS.has(section)
  ) {
    return ['post_lhs_operator'];
  }

  // Post-value in `expr_value` at top-level paren depth: the value
  // RHS is complete (`col = 200 ‸`, `col = 'x' ‸`) and the only
  // syntactically valid next tokens are the logical connectives
  // AND/OR. Restricted to parenDepth === 0 because inside
  // `IN (200, 300 ‸)` the next token is a comma or closing paren,
  // not an operator at all.
  if (
    section === 'expr_value' &&
    parenDepth === 0 &&
    !hasWordAtCursor &&
    previousTokenType !== undefined &&
    POST_LHS_TOKEN_TYPES.has(previousTokenType)
  ) {
    return ['post_rhs_operator'];
  }

  switch (section) {
    case 'top_level':
      return ['keyword'];

    case 'with_def':
      // User is naming a CTE — nothing useful to suggest. Return keywords
      // so the dropdown isn't empty.
      return ['keyword'];

    case 'select_list':
    case 'select_distinct':
      // Wide net: columns, functions, aggregates. Star is a keyword too.
      // When directly after a VAR (could be an alias position), keep
      // keywords so AS / FROM still show up.
      if (previousTokenType === 'VAR') {
        return ['keyword', 'column', 'function', 'aggregate'];
      }
      return ['column', 'function', 'aggregate', 'keyword'];

    case 'from':
      return ['table', 'cte', 'subquery_alias', 'table_function', 'database'];

    case 'from_alias':
      // Right after a table identifier — typically an alias. Suggest
      // keywords (AS, JOIN variants, WHERE, ...). Including table again
      // would be wrong — there's already one here.
      return ['keyword'];

    case 'join_on':
    case 'join_using':
      return ['column', 'function', 'keyword'];

    case 'where':
    case 'having':
      return ['column', 'function', 'aggregate', 'keyword'];

    case 'group_by':
    case 'order_by':
      return ['column', 'function', 'keyword'];

    case 'limit':
      return ['keyword'];

    case 'settings_name':
      return ['setting'];

    case 'settings_value':
      // No completion to offer — settings values are literals — but
      // returning an empty list breaks editors that expect at least
      // keywords. Return keywords for safety.
      return ['keyword'];

    case 'expr_value':
      return ['value', 'column', 'function', 'keyword'];

    case 'expr':
      return ['column', 'function', 'aggregate', 'keyword'];

    case 'qualified_column':
      return ['column'];

    case 'cast_type':
      return ['data_type'];

    case 'engine_name':
      return ['engine'];

    case 'window_def':
      // Window definitions accept columns (for PARTITION/ORDER BY),
      // keywords (ROWS, RANGE, BETWEEN, UNBOUNDED, …), and functions.
      return ['column', 'keyword', 'function'];

    case 'string_literal':
    case 'comment':
      // The editor should not show completion in these positions —
      // return keyword as a single-item fallback to keep contracts
      // (non-empty list) intact.
      return ['keyword'];
  }
}
