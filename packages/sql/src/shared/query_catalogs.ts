import type { TableFunctionTableArgument } from './table_function_table.ts';
import type { QueryBuilder, QueryExpressionNode, QueryMacro } from './query_node.ts';
import type { SQLDialect } from './sql_dialect.ts';

/** A column selector restricted to candidate names without changing which columns it can expose. */
export interface ColumnSelection {
  /** Candidate names accepted by the selector; this does not prove that those columns exist. */
  matches: readonly string[];
  /** Restricted selector, or undefined when no candidate matches. */
  expression: QueryExpressionNode | undefined;
}

/**
 * The lowering of each macro, by macro name, from the macro's operands, with
 * each new node built by `build`. A `measure` has no entry because the view
 * compiler lowers it before rendering.
 */
export type QueryMacroLowerings = {
  readonly [M in QueryMacro as Exclude<keyof M & string, 'measure'>]: (
    operands: M[keyof M],
    build: QueryBuilder,
  ) => QueryExpressionNode;
};

/** The lowering tables of a dialect's catalogs. */
export interface QueryLowerings {
  /** The expression each macro stands for; read by `QueryMacroNode.lower`. */
  readonly macros: QueryMacroLowerings;
}

/** A dialect's function classes, equivalence rules, and macro lowerings. */
export interface QueryCatalogs extends QueryLowerings {
  /** The dialect's name, under which a node keeps its analysis. */
  readonly name: SQLDialect;

  /** Is `name` an aggregate function in this dialect, combinators included? */
  isAggregateFunction(name: string): boolean;

  /**
   * Whether a call to the scalar function `name` returns one value per row
   * that depends only on its arguments. False for a function that can return
   * different values for the same arguments, and for one that changes the
   * number of rows.
   */
  isPureFunction(name: string): boolean;

  /**
   * Whether a call to `name` selects columns by name or pattern (ClickHouse's
   * `COLUMNS(…)`), so which columns it reads cannot be seen from its arguments.
   */
  isColumnMatcher(name: string): boolean;

  /** Whether a function argument can name a relation instead of a scalar value. */
  hasRelationArguments(name: string): boolean;

  /**
   * The argument of the table function `name` that names the table the call
   * reads, or `undefined` when the function reads no named table. The other
   * arguments are scalar values.
   */
  tableFunctionTable(name: string): TableFunctionTableArgument | undefined;

  /** Source names that can supply an unqualified reference, including implicit subcolumn parents; undefined means unresolved. */
  columnReferenceOrigins(name: string): readonly string[] | undefined;

  /** Restricts a selector to candidate names while preserving enumeration semantics; undefined means unresolved. */
  columnSelection(
    expression: QueryExpressionNode,
    names: readonly string[],
  ): ColumnSelection | undefined;

  /**
   * Returns the form of `node` used to compare definitions under this
   * dialect's rules. Two definitions are the same when their forms have the
   * same `structuralKey`. Names are compared as written; expand view scalars
   * first.
   */
  canonicalExpression(node: QueryExpressionNode): QueryExpressionNode;
}
