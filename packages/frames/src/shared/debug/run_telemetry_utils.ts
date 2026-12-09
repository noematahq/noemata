import { isExecutedDBCacheState } from '@noemata/telemetry/semconv';
import type { RunInspectable, RunQuery } from './frame_run_telemetry.ts';

/** Depth-first lookup of an inspectable by its readable node id. */
export function findInspectable(
  nodes: readonly RunInspectable[],
  id: string,
): RunInspectable | undefined {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }
    const found = findInspectable(node.children, id);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** Flattens the inspectable tree to one level, in tree order. */
export function flattenInspectables(nodes: readonly RunInspectable[]): RunInspectable[] {
  return nodes.flatMap((node) => [node, ...flattenInspectables(node.children)]);
}

/** Returns semantic SQL when available, otherwise the source SQL. */
function querySourceSQL(query: RunQuery): string {
  return query.semanticSQL ?? query.sourceSQL;
}

/** Returns `sql` as trimmed, non-empty lines. */
function sqlLines(sql: string): string[] {
  return sql
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Returns the query SQL as trimmed, non-empty lines. */
export function querySourceLines(query: RunQuery): string[] {
  return sqlLines(querySourceSQL(query));
}

/** Returns the first line of a query's SQL, or its ID when no SQL is available. */
export function querySourceLabel(query: RunQuery): string {
  return querySourceLines(query)[0] ?? query.id;
}

/** Returns whether the query was served from the in-process cache. */
export function isInMemoryQuery(query: RunQuery): boolean {
  return query.cache === 'memory';
}

/** Returns whether the backend executed the query. */
export function isBackendExecution(query: RunQuery): boolean {
  return isExecutedDBCacheState(query.cache);
}

/** Sums query durations, counting overlapping durations separately. */
export function totalQueryDurationMs(queries: readonly RunQuery[]): number {
  return queries.reduce((total, query) => total + (query.end - query.start), 0);
}
