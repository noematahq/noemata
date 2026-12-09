import type { QueryRenderContext } from '@noemata/sql/query_node.ts';
import type { DBQueryContext } from './frame_runtime.ts';

/**
 * Resolves a level's statement-context reference against the execution root.
 * Returns `level` when it has no reference and throws a `TypeError` when the
 * root does not carry the referenced level.
 */
export function statementLevelContext(
  level: QueryRenderContext,
  root: DBQueryContext,
): DBQueryContext {
  if (level.level === undefined) {
    return level;
  }
  const context = root.levels?.[level.level];
  if (context === undefined) {
    throw new TypeError(
      `A level reads the context of statement level ${level.level}, which the execution's root context does not carry.`,
    );
  }
  return context;
}
