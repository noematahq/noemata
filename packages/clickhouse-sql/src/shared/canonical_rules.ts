import type { CanonicalRules } from '@noemata/sql/compile/canonical_expression.ts';
import {
  q,
  type QueryBinaryOperator,
  type QueryExpressionNode,
  type QueryNode,
  type QuerySyntaxNode,
} from '@noemata/sql/query_node.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import type { ASTFragment } from '@noemata/sql/ast/ast_fragment.ts';
import type { ClickHouseExpression } from './ast.ts';
import { print } from './print.ts';
import { printASTFragment } from './print_ast.ts';
import { readClickHouseSyntax, reductionBuilders } from './syntax_reading.ts';
import { expressionTree, keepsSyntaxFragment, keptSyntaxFragment } from './syntax_trees.ts';
import { toQueryExpressionNode } from './to_query_node.ts';

/** The dialect name under which a syntax keeps its ClickHouse reading. */
const DIALECT = 'clickhouse';
const LINE = { pretty: false };

/**
 * Operators whose operands ClickHouse evaluates to the same value and type in
 * either order. `IS [NOT] DISTINCT FROM` is left out:
 * `isNotDistinctFrom(Nullable(Bool) true, 255)` is 1 and the reverse is 0.
 */
const COMMUTATIVE: ReadonlySet<string> = new Set(['equal', 'not_equal', 'multiply']);

/**
 * Operators whose operands commute when one of them is a number literal. `+`
 * between two intervals builds a tuple in operand order, and a date plus
 * `(1 month, 1 day)` differs from a date plus `(1 day, 1 month)`.
 */
const COMMUTATIVE_WITH_NUMBER: ReadonlySet<string> = new Set(['add']);

/**
 * Operators whose chains may be flattened and reordered.
 *
 * ClickHouse evaluates an `AND`/`OR` operand only on the rows the operands
 * before it leave undecided. Reordering can therefore turn an evaluation that
 * throws into one that returns rows: `intDiv(10, x) > 1 AND x != 0` throws
 * where `x != 0 AND intDiv(10, x) > 1` does not. When neither order throws,
 * both return the same values. Flattening can change a chain's type between
 * `Bool` and `UInt8`, which hold the same 0 and 1.
 */
const REORDERED: ReadonlySet<string> = new Set(['and', 'or']);

/**
 * ClickHouse's rules for comparing definitions, verified by
 * the `definition_key_soundness_*.integration.test.ts` files.
 *
 * `IN` lists keep their order: ClickHouse reads the list as one tuple when the
 * left operand is a tuple of the same length, so for a column `v` holding
 * `(1, 2)`, `v IN (1, 2)` is 1 and `v IN (2, 1)` is 0.
 */
export const CLICKHOUSE_CANONICAL_RULES: CanonicalRules = {
  spelling,
  commutes(operator, left, right) {
    const name = operatorName(operator);
    if (COMMUTATIVE_WITH_NUMBER.has(name)) {
      return isNumberLiteral(left) || isNumberLiteral(right);
    }
    return COMMUTATIVE.has(name);
  },
  reorders: (operator) => REORDERED.has(operatorName(operator)),
};

/**
 * Reads expression text as the tree it parses to, or as the text the parser
 * prints, and reads a `coalesce` call, which is how the reader keeps
 * `ifNull(a, b)`, as the coalesce node.
 *
 * A text leaf without values whose syntax keeps a fragment in a table reads
 * the reduction that the syntax keeps as its reading, and a leaf that stays
 * text prints the kept fragment: no call parses, decodes or reduces again.
 * Any other leaf reads a tree at each call and reduces it: a leaf with
 * values, because a reading holds no values, and a leaf whose syntax keeps
 * its fragment on the instance. The tree is parsed at the first read of the
 * syntax and decoded from the kept fragment after.
 */
function spelling(
  expression: QueryExpressionNode | NodeRead<QueryExpressionNode>,
): QueryExpressionNode {
  const read = NodeRead.from(expression);
  if (read.is('syntax')) {
    const node = read.node;
    const { syntax, parameters } = node.body;
    if (syntax.position !== 'expression') {
      return node;
    }
    let printed: string;
    try {
      let kept: ASTFragment | undefined;
      let parsed: ClickHouseExpression | undefined;
      let tree: QueryNode;
      if (parameters === undefined && keepsSyntaxFragment(syntax)) {
        const reading = syntax.reading(DIALECT, readClickHouseSyntax);
        if (!('node' in reading)) {
          return node;
        }
        tree = reading.node;
        kept = keptSyntaxFragment(syntax);
      } else {
        parsed = expressionTree(node as QuerySyntaxNode<'expression'>);
        tree = toQueryExpressionNode(parsed, {
          parameters,
          build: reductionBuilders(syntax),
        }).node;
        kept = keptSyntaxFragment(syntax);
      }
      if (!(tree.kind === 'syntax')) {
        return tree as QueryExpressionNode;
      }
      printed =
        kept !== undefined
          ? printASTFragment(kept, LINE)
          : print(parsed ?? expressionTree(node as QuerySyntaxNode<'expression'>));
    } catch {
      return node;
    }
    return printed === node.text
      ? node
      : q.uncached.syntax.expression({ sql: printed, parameters });
  }
  if (
    read.is('function_call') &&
    typeof read.node.body.name === 'string' &&
    read.node.body.name.toLowerCase() === 'coalesce'
  ) {
    return q.uncached.coalesce(read.list('arguments').map((argument) => argument.wrapped()));
  }
  // The rules compare the result with the input to detect a new spelling.
  return expression instanceof NodeRead ? expression.wrapped() : expression;
}

function operatorName(operator: QueryBinaryOperator): string {
  return Object.keys(operator)[0]!;
}

function isNumberLiteral(node: QueryExpressionNode | NodeRead<QueryExpressionNode>): boolean {
  const read = NodeRead.from(node);
  return read.is('literal') && 'number' in read.node.body;
}
