import { AST_FIRST_DIALECT_FLAG } from '@noemata/sql/ast/ast_words.ts';

/**
 * The flags that ClickHouse fragments set beside the format's flags
 * (`AST_FLAG_PARAMETER`, `AST_FLAG_HOLE`). A fragment's flags cover its own
 * records and the fragments it references.
 *
 * @module
 */

/**
 * A call without `OVER` that aggregates: a call of an aggregate function,
 * with or without a combinator, or a call with `DISTINCT` or `FILTER`.
 */
export const AST_FLAG_AGGREGATE = AST_FIRST_DIALECT_FLAG;
/** A call with `OVER`, or a named window of a select. */
export const AST_FLAG_WINDOW = AST_FIRST_DIALECT_FLAG << 1;
/** A query in expression position: a scalar subquery, or the operand of `IN` or `EXISTS`. */
export const AST_FLAG_SUBQUERY = AST_FIRST_DIALECT_FLAG << 2;
/**
 * A named parameter or a placeholder of unparsed text whose name has the
 * shape of a position name (`qpN`) and which holds no value in the tree. A
 * composer does not reference a fragment with this flag: it composes the
 * node again, so that it sees the name and leaves the position unused.
 */
export const AST_FLAG_POSITION_NAME = AST_FIRST_DIALECT_FLAG << 3;
/**
 * A `raw` record of text with a brace in which the lexer finds no
 * placeholder. A database can still read a placeholder in such text, so a
 * statement that holds one binds the values that it reads by name.
 */
export const AST_FLAG_UNREADABLE_TEXT = AST_FIRST_DIALECT_FLAG << 4;
