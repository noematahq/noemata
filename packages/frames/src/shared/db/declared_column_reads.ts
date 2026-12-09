import type { AnalysisContext } from '@noemata/sql/analysis_context.ts';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { HOST_FRAME_ID } from '../view/model/view_scope.ts';
import {
  CLUSTER_NAME,
  DEPLOYMENT_NAME,
  TIME_BUCKET,
  TIME_END,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_RANGE,
  TIME_START,
  TIMESTAMP,
} from './frame_runtime.ts';

/**
 * The scalars a level binds for every view table: the window scalars, the
 * time scalars of a table with a timestamp, the deployment and cluster names,
 * and the host frame ID. An expression of a view table can read each of them
 * by name.
 */
export const LEVEL_SCALAR_NAMES: ReadonlySet<string> = new Set([
  TIME_START,
  TIME_END,
  TIME_RANGE,
  TIME_GRAIN,
  TIME_INTERVAL,
  TIME_BUCKET,
  TIMESTAMP,
  DEPLOYMENT_NAME,
  CLUSTER_NAME,
  HOST_FRAME_ID,
]);

/**
 * The names that `node`, an expression over a declared table, reads as
 * columns that `declaredColumns` does not list, in the order `node` reads
 * them. A name counts as a column when `binds` does not accept it as a scalar
 * or parameter of the table and it is none of {@link LEVEL_SCALAR_NAMES}.
 *
 * Returns `undefined` when the names `node` reads cannot be listed: it holds
 * text that the parser of `context` cannot read, a qualified name, a
 * subquery, `*`, a column matcher, a call with a relation argument, or a
 * named window.
 */
export function undeclaredColumnReads(
  node: QueryExpressionNode,
  declaredColumns: ReadonlyMap<string, string>,
  binds: (name: string) => boolean,
  context: AnalysisContext,
): string[] | undefined {
  const names = freeNames(levelReferences(node.parse(context), context));
  if (names === undefined) {
    return undefined;
  }
  const undeclared: string[] = [];
  for (const name of names) {
    if (!declaredColumns.has(name) && !binds(name) && !LEVEL_SCALAR_NAMES.has(name)) {
      undeclared.push(name);
    }
  }
  return undeclared;
}
