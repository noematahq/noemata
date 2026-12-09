import type { ClickHouseQueryExpression } from './ast.ts';
import { FormatClauseError } from './format_clause_error.ts';
import { MaterializedRecursiveCTEError } from './materialized_recursive_cte_error.ts';
import { SQLParseError, type SQLParseFailure, type SyntaxTree } from './parse_error.ts';
import { walk } from './traverse.ts';

/**
 * The fields of the error a statement text throws. The syntax keeps these
 * fields instead of the error, whose stack trace retains the objects of the
 * compilation that first read the text.
 */
export type StatementFailure =
  { parse: SQLParseFailure } | { format: string } | { materialized_recursive_cte: string };

/** A statement tree that passed validation, or the failure of parsing or statement checks. */
export type StatementParse =
  { statement: ClickHouseQueryExpression } | { failure: StatementFailure };

/** Returns the statement of `parsed` or throws a new error for its failure. */
export function checkedStatement(parsed: StatementParse): ClickHouseQueryExpression {
  if ('failure' in parsed) {
    throw statementError(parsed.failure);
  }
  return parsed.statement;
}

/** A new error for `failure`. */
function statementError(failure: StatementFailure): Error {
  if ('parse' in failure) {
    return SQLParseError.from(failure.parse);
  }
  if ('format' in failure) {
    return new FormatClauseError(failure.format);
  }
  return new MaterializedRecursiveCTEError(failure.materialized_recursive_cte);
}

/** The statement of `syntax`, or the failure of its parse or of the statement checks. */
export function checkStatement(syntax: SyntaxTree<ClickHouseQueryExpression>): StatementParse {
  if ('failure' in syntax) {
    return { failure: { parse: syntax.failure } };
  }
  const statement = syntax.tree;
  const format = formatClause(statement);
  if (format !== undefined) {
    return { failure: { format } };
  }
  const cte = materializedRecursiveCTE(statement);
  if (cte !== undefined) {
    return { failure: { materialized_recursive_cte: cte } };
  }
  return { statement };
}

/** The name of the `FORMAT` clause a statement ends in, on any select of a set operation. */
function formatClause(statement: ClickHouseQueryExpression): string | undefined {
  if ('select' in statement) {
    return statement.select.format?.name;
  }
  if ('set_operation' in statement) {
    const { first, rest } = statement.set_operation;
    return [first, ...rest.map((operand) => operand.query)]
      .map(formatClause)
      .find((name) => name !== undefined);
  }
  return undefined;
}

/** The name of the first `MATERIALIZED` CTE in a `WITH RECURSIVE` clause of `statement`. */
function materializedRecursiveCTE(statement: ClickHouseQueryExpression): string | undefined {
  let name: string | undefined;
  walk(statement, (node) => {
    if (name !== undefined) {
      return false;
    }
    if ('select' in node && node.select.with?.recursive === true) {
      for (const item of node.select.with.items) {
        if ('cte' in item && item.cte.materialized === true) {
          name = item.cte.name;
          return false;
        }
      }
    }
    return undefined;
  });
  return name;
}
