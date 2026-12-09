import { QueryNodeBase } from './query_node_base.ts';
import type { QueryExpressionNode } from './query_node.ts';
import type { QueryParser } from './query_parser.ts';

/**
 * The column an expression names, when `parser` reads it as one unqualified
 * identifier; `undefined` for a qualified path or any other expression. An
 * authored node or a text leaf is read as the expression it stands for.
 */
export function columnName(node: QueryExpressionNode, parser: QueryParser): string | undefined {
  const parsed = QueryNodeBase.parseThrough(node, parser.context);
  return parsed.kind === 'identifier' && typeof parsed.body === 'string' ? parsed.body : undefined;
}
