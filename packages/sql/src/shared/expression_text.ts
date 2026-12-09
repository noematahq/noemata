import type { QueryExpressionNode } from './query_node.ts';
import { QueryNodeBase } from './query_node_base.ts';
import type { QueryRenderer } from './query_renderer.ts';

/**
 * Returns authored SQL text as written, read through an authored node, or
 * renders other nodes with `renderer`.
 */
export function expressionText(node: QueryExpressionNode, renderer: QueryRenderer): string {
  const read = QueryNodeBase.readThroughToText(node);
  if (read.kind === 'syntax' && read.body.parameters === undefined) {
    return read.text;
  }
  return renderer.render(read).sql;
}
