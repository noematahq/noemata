import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { parseExpression } from '@noemata/clickhouse-sql/parser.ts';
import { renderedExpression } from '@noemata/clickhouse-sql/rendered_expression.ts';
import { identifierName } from '@noemata/clickhouse-sql/text.ts';
import { toQueryExpressionNode } from '@noemata/clickhouse-sql/to_query_node.ts';
import { transform } from '@noemata/clickhouse-sql/traverse.ts';
import { q, type QueryExpressionNode, type QueryBuilder } from '@noemata/sql/query_node.ts';

/** The prefix of the identifier that marks an expression slot in a template's text. */
const SLOT = '__nm_slot_';

/** A name spliced into a template's text, such as a function name. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The ClickHouse expression a template writes, with each expression part in
 * the place of its slot. A string part is a name, such as a function name,
 * and is part of the template's text, which each call parses.
 */
export function sql(
  strings: TemplateStringsArray,
  ...parts: readonly (string | ClickHouseExpression)[]
): ClickHouseExpression {
  let text = strings[0]!;
  const slots: ClickHouseExpression[] = [];
  parts.forEach((part, index) => {
    if (typeof part === 'string') {
      if (!NAME.test(part)) {
        throw new Error(`A template name part is not a name: ${part}`);
      }
      text += part;
    } else {
      text += `${SLOT}${slots.push(part) - 1}`;
    }
    text += strings[index + 1]!;
  });
  const parsed = parseExpression(text);
  if (slots.length === 0) {
    return parsed;
  }
  return transform(parsed, (node) => {
    const name = 'identifier' in node ? identifierName(node.identifier) : undefined;
    return name?.startsWith(SLOT) ? slots[Number(name.slice(SLOT.length))]! : node;
  });
}

/** The identifier `name`. */
export function ident(name: string): ClickHouseExpression {
  return { identifier: { parts: [name] } };
}

/** The number literal `value`, as written. */
export function number(value: number | string): ClickHouseExpression {
  return { number: { text: String(value) } };
}

/**
 * Returns a call of `name` with `args` and, for a parametric aggregate, its
 * parameter list. `name` must be a function name written by rollup code.
 */
export function call(
  name: string,
  args: readonly ClickHouseExpression[],
  parameters?: readonly ClickHouseExpression[],
): ClickHouseExpression {
  return {
    call: {
      name,
      args: [...args],
      ...(parameters === undefined ? {} : { parameters: [...parameters] }),
    },
  };
}

/** The tuple of `items`. */
export function tuple(items: readonly ClickHouseExpression[]): ClickHouseExpression {
  return { tuple: { items: [...items] } };
}

/**
 * The conjunction of `conditions`, which must not be empty, with the operands
 * of a nested conjunction among its own, as the parser reads `a AND b AND c`.
 */
export function and(conditions: readonly ClickHouseExpression[]): ClickHouseExpression {
  const operands = conditions.flatMap((condition) =>
    'call' in condition && condition.call.name === 'and' && condition.call.operator === true
      ? condition.call.args
      : [condition],
  );
  return operands.length === 1
    ? operands[0]!
    : { call: { name: 'and', args: operands, operator: true } };
}

/**
 * The syntax tree of authored SQL text: the text's query nodes, read in the
 * ClickHouse dialect, printed and parsed again. `build` are the builders of
 * the relation that authors the text.
 */
export function authored(build: QueryBuilder, text: string): ClickHouseExpression {
  return expressionTree(build.syntax.expression(text).parse(clickhouseDialect.context));
}

/**
 * The ClickHouse syntax tree of the SQL `node` renders. SQL the parser cannot
 * read is one raw node, which prints as written.
 */
export function expressionTree(node: QueryExpressionNode): ClickHouseExpression {
  const { sql, ast } = renderedExpression(node);
  return ast ?? { raw: { sql } };
}

/**
 * The query node of a ClickHouse syntax tree, as the dialect reads the tree's
 * SQL, marked as native.
 */
export function expressionNode(
  build: QueryBuilder,
  tree: ClickHouseExpression,
): QueryExpressionNode {
  return q.uncached.native(toQueryExpressionNode(tree, { build }).node, 'clickhouse');
}
