import type { DBQueryContext, DBQueryFilter } from './frame_runtime.ts';

/**
 * The context a level whose render context is `context` compiles under when
 * its compile applies `filters`: `context` with `filters` for a filtered
 * level, and `context` itself otherwise.
 */
export function filteredLevelContext(
  context: DBQueryContext,
  filters: readonly DBQueryFilter[],
): DBQueryContext {
  return context.filtered === true && filters.length > 0 && context.filters !== filters
    ? { ...context, filters }
    : context;
}
