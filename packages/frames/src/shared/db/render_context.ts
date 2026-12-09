import type { QueryNode, QueryRenderContext } from '@noemata/sql/query_node.ts';
import { q, withLevelContext } from '@noemata/sql/query_node.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import { rewriteRead } from '@noemata/sql/template_rewrite.ts';
import type { DBQueryContext } from './frame_runtime.ts';

/**
 * A level's `DBQueryContext` as the `QueryRenderContext` its select node
 * carries: the same fields without the compile's filters. The window and the
 * width are copied, like the `TimeContext` stamp copies them: a node outlives
 * the context it was built from, and a reader of a live object would see
 * values the level was never compiled for. A level without a window still
 * carries its timezone.
 */
export function toRenderContext(context: DBQueryContext): QueryRenderContext | undefined {
  const projected: QueryRenderContext = {
    ...(context.timerange !== undefined && { timerange: { ...context.timerange } }),
    ...(context.selectedEnd !== undefined && { selectedEnd: context.selectedEnd }),
    ...(context.resolution !== undefined && { resolution: context.resolution }),
    ...(context.timezone !== undefined && { timezone: context.timezone }),
    ...(context.transform !== undefined && { transform: context.transform }),
    ...(context.interval !== undefined && { interval: { ...context.interval } }),
    ...(context.filtered === true && { filtered: true }),
  };
  return Object.keys(projected).length > 0 ? projected : undefined;
}

/**
 * The node with a level's render context stamped on it: on a select or set
 * operation as the compiler reads it, on a statement leaf for the compiler to
 * carry over when it parses the text. A template invocation keeps its
 * template and arguments, and its prepared body carries the context.
 */
export function withRenderContext<T extends QueryNode>(
  node: T,
  context: QueryRenderContext | undefined,
): T {
  if (context === undefined) {
    return node;
  }
  // A statement reads as one node, and the stamped node holds the same position.
  return rewriteRead(node, NodeContext.empty, (level) =>
    level.kind === 'syntax' && level.body.syntax.position === 'statement'
      ? q.uncached.syntax.statement({ sql: level.text, parameters: level.body.parameters }, context)
      : withLevelContext(level, context),
  ) as T;
}
