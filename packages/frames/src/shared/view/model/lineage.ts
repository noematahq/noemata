import isEqual from 'lodash-es/isEqual.js';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { ViewScalarNode } from './view_scalar_node.ts';
import { expressionsEqual, scalarDefinitionsEqual } from './expressions_equal.ts';
import type { ViewRelationNode } from './view_relation_node.ts';

/**
 * Returns each table's proven ancestor names, nearest first. An ancestor is
 * proven when the view exposes that name with the same physical table and
 * relation, a predicate prefix, and scalars also defined by the table. Lineage
 * names come from the declaring frame's namespace, so a name may resolve to a
 * different table or no table in this view. Tables without proven ancestors
 * have no entry.
 */
export function provenAncestors(
  tables: ReadonlyMap<string, ViewRelationNode>,
): Map<string, readonly string[]> {
  const ancestors = new Map<string, readonly string[]>();
  for (const [name, table] of tables) {
    const proven = table.lineage.filter((ancestor) => {
      const exposed = tables.get(ancestor);
      return (
        ancestor !== name &&
        exposed !== undefined &&
        exposed.table === table.table &&
        isEqual(exposed.relation, table.relation) &&
        isWherePrefix(exposed.where, table.where) &&
        scalarsContained(exposed.scalars, table.scalars)
      );
    });
    if (proven.length > 0) {
      ancestors.set(name, proven);
    }
  }
  return ancestors;
}

/** Whether `prefix` is a leading run of `where`, element-wise predicate-equal. */
function isWherePrefix(
  prefix: readonly QueryExpressionNode[],
  where: readonly QueryExpressionNode[],
): boolean {
  return (
    prefix.length <= where.length &&
    prefix.every((predicate, index) => expressionsEqual(predicate, where[index]!))
  );
}

/** Whether every scalar in `subset` appears in `superset` with the same definition. */
function scalarsContained(
  subset: ReadonlyMap<string, ViewScalarNode>,
  superset: ReadonlyMap<string, ViewScalarNode>,
): boolean {
  if (subset === superset) {
    return true;
  }
  for (const [name, definition] of subset) {
    const other = superset.get(name);
    if (other === undefined || !scalarDefinitionsEqual(other, definition)) {
      return false;
    }
  }
  return true;
}
