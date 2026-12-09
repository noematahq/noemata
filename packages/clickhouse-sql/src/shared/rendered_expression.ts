import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ClickHouseExpression } from './ast.ts';
import { parseExpressionSyntax } from './parser.ts';
import { renderQueryExpressionNode } from './render_query_node.ts';

/** Rendered ClickHouse SQL, its parameters, and the tree the SQL parses to. */
export interface RenderedExpression {
  readonly sql: string;
  /** The bound values of the text's placeholders, by name; `undefined` when it has none. */
  readonly parameters: Readonly<Record<string, unknown>> | undefined;
  /** The parse of `sql`; `null` when the parser cannot read `sql`. */
  readonly ast: ClickHouseExpression | null;
}

/**
 * Returns the SQL text `node` renders, its parameters, and the ClickHouse tree
 * of that text. Each call prints `node` and parses the printed text.
 */
export function renderedExpression(node: QueryExpressionNode): RenderedExpression {
  const { sql, parameters } = renderQueryExpressionNode(node);
  return { sql, parameters, ast: parsedExpression(sql) };
}

/** The tree of the expression `sql`, or `null` when the parser cannot read it. */
function parsedExpression(sql: string): ClickHouseExpression | null {
  const parsed = parseExpressionSyntax(sql);
  return 'tree' in parsed ? parsed.tree : null;
}
