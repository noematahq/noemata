import { q } from './query_node.ts';

/**
 * Cached literal nodes and select items used to build queries. Each constant
 * is the node `q.cached` returns for that syntax.
 * @module
 */

/** The `NULL` literal. */
export const NULL = q.cached.null();

/** The `true` literal. */
export const TRUE = q.cached.bool(true);

/** The `false` literal. */
export const FALSE = q.cached.bool(false);

/** The number literal `0`. */
export const ZERO = q.cached.number(0);

/** The number literal `1`. */
export const ONE = q.cached.number(1);

/** The empty string literal. */
export const EMPTY_STRING = q.cached.string('');

/** The time zone literal `'UTC'`. */
export const UTC = q.cached.string('UTC');

/** The unqualified `*` select item. */
export const SELECT_STAR = q.cached.selectStar();
