/**
 * Visual categories the highlight overlay assigns to completion tokens.
 *
 * Categories are the styling unit — multiple token types map to
 * the same category (e.g. all comparators are `operator`). Keeping the
 * category set small means dark/light theming has a small surface area.
 */
export type TokenCategory =
  'keyword' | 'operator' | 'identifier' | 'number' | 'string' | 'punctuation';

/**
 * Token types that render as SQL keywords.
 *
 * Curated rather than wildcarded so that types we have not classified yet
 * fall through to `punctuation` (the visually safe default) instead of
 * being incorrectly bolded.
 */
const KEYWORD_TOKENS: ReadonlySet<string> = new Set([
  'ALL',
  'ALTER',
  'AND',
  'ANY',
  'AS',
  'ASOF',
  'BETWEEN',
  'BY',
  'CAST',
  'CREATE',
  'CROSS',
  'DATABASE',
  'DICTIONARY',
  'DISTINCT',
  'DROP',
  'EXCEPT',
  'FROM',
  'FULL',
  'GROUP',
  'GROUPS',
  'HAVING',
  'IN',
  'INNER',
  'INSERT',
  'INTERSECT',
  'INTO',
  'IS',
  'JOIN',
  'LEFT',
  'LIKE',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'OUTER',
  'OVER',
  'PARTITION',
  'PREWHERE',
  'RANGE',
  'RIGHT',
  'ROWS',
  'SELECT',
  'SETTINGS',
  'TABLE',
  'TRUNCATE',
  'UNION',
  'USING',
  'VIEW',
  'WHERE',
  'WITH',
]);

/**
 * Token types that render as operators.
 *
 * Comparators, logical operators, and arithmetic operators. Punctuation
 * (parens, commas, dots, semicolons) is intentionally not here — it gets
 * the muted `punctuation` color so it doesn't compete with operators
 * carrying actual semantic weight.
 */
const OPERATOR_TOKENS: ReadonlySet<string> = new Set([
  'EQ',
  'NE',
  'NEQ',
  'GT',
  'GTE',
  'GE',
  'LT',
  'LTE',
  'LE',
  'ARROW',
  'PLUS',
  'MINUS',
  'STAR',
  'SLASH',
  'PERCENT',
]);

/**
 * Token types that render as string literals.
 *
 * `STRING` is single-quoted SQL; `DQ_STRING` and `BT_STRING` are
 * double-quoted and back-ticked identifiers respectively. We treat the
 * back-tick form as a string for highlighting purposes even though
 * semantically it is an identifier — its visual delimiter reads as a
 * quoted literal.
 */
const STRING_TOKENS: ReadonlySet<string> = new Set(['STRING', 'DQ_STRING', 'BT_STRING']);

/** Returns the visual category for a completion token type. */
export function tokenCategory(type: string): TokenCategory {
  if (KEYWORD_TOKENS.has(type)) {
    return 'keyword';
  }
  if (OPERATOR_TOKENS.has(type)) {
    return 'operator';
  }
  if (STRING_TOKENS.has(type)) {
    return 'string';
  }
  if (type === 'NUMBER') {
    return 'number';
  }
  if (type === 'VAR') {
    return 'identifier';
  }
  return 'punctuation';
}

/**
 * Chakra color tokens per category.
 *
 * Picked to give keywords the most weight, then operators / literals,
 * with identifiers in the default foreground. Theme tokens (rather than
 * hex literals) so dark mode resolves automatically via the Chakra
 * color palette.
 */
export const TOKEN_COLOR: Record<TokenCategory, string> = {
  keyword: 'purple.500',
  operator: 'cyan.600',
  identifier: 'fg',
  number: 'orange.500',
  string: 'green.600',
  punctuation: 'fg.muted',
};

/**
 * Categories that render with bold weight.
 *
 * Keywords only — overusing bold flattens the visual hierarchy.
 */
export const TOKEN_BOLD: ReadonlySet<TokenCategory> = new Set(['keyword']);
