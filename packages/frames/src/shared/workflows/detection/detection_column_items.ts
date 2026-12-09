import type { QueryAliasedSelectItemNode, QueryBuilder } from '@noemata/sql/query_node.ts';
import { ALERT_JOIN_ALIASES } from './alert_columns.ts';

/**
 * `name AS name` of a column a detection statement selects. The names are the
 * columns of a detection's statements, which the definition and its settings
 * fix, so the statements of one frame store select the same cached item.
 */
export function detectionColumnItem(build: QueryBuilder, name: string): QueryAliasedSelectItemNode {
  return build.columnItem(name);
}

/** The {@link detectionColumnItem} of each of `names`, in order. */
export function detectionColumnItems(
  build: QueryBuilder,
  names: readonly string[],
): QueryAliasedSelectItemNode[] {
  return names.map((name) => build.columnItem(name));
}

/** `c.name AS name`: the column `name` of the alert machine's evaluation, as the join query reads it. */
export function evaluationColumnItem(
  build: QueryBuilder,
  name: string,
): QueryAliasedSelectItemNode {
  return build.selectItemAs(name, build.ident([ALERT_JOIN_ALIASES.evaluation, name]));
}
