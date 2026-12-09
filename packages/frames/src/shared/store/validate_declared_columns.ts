import { escapePointerSegment } from '@noemata/cwd/json';
import { isViewMeasureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { undeclaredColumnReads } from '../db/declared_column_reads.ts';
import { entryNodes } from '../view/model/entry_checks.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import type { ViewRelationNode } from '../view/model/view_relation_node.ts';
import { authoredPointer } from '../view/resolve/resolve_view_node.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/**
 * Author-time errors for the expressions of a view's tables that read a
 * column the `table` entry of their physical table does not list.
 *
 * The check covers what the entry of each table adds: its `where`, its
 * `timestamp`, its series fields, its `with` expressions, and its parameter
 * bindings. An imported table is checked for what the import adds; the
 * imported frame reports the rest.
 *
 * Three kinds of expression are not checked. A measure is not, because its
 * reads are known only once a dialect lowers it. An expression whose names
 * cannot be listed is not (`undeclaredColumnReads`). The expressions of a
 * table with a tagged `from` are not, because they read the output of that
 * `from`. A query that reads an undeclared column through one of them fails
 * when it compiles (`UndeclaredColumnError`).
 */
export function validateDeclaredColumns(view: ViewNode): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const relations of [view.relations, view.parameterizedRelations]) {
    for (const [tableName, relation] of relations) {
      addRelationIssues(issues, tableName, relation);
    }
  }
  return issues;
}

/** Adds the issues of the expressions that the entry of `relation` adds. */
function addRelationIssues(
  issues: DocumentIssue[],
  tableName: string,
  relation: ViewRelationNode,
): void {
  const { declared, declaredColumns, entry } = relation;
  if (declared === null || declaredColumns === undefined) {
    return;
  }
  const scalars = relation.scalars;
  const binds = (name: string): boolean =>
    scalars.has(name) || relation.parameters.includes(name) || entry.parameters.includes(name);
  const tablePointer = `/view/tables/${escapePointerSegment(tableName)}`;
  for (const { field, node } of entryNodes(entry)) {
    if (isViewMeasureNode(node)) {
      continue;
    }
    const undeclared = undeclaredColumnReads(
      node,
      declaredColumns,
      binds,
      relation.dialect.query.context,
    );
    for (const column of undeclared ?? []) {
      issues.push({
        kind: 'view_undeclared_column',
        pointer: authoredPointer(node) ?? tablePointer,
        message:
          `\`${field}\` of table "${tableName}" reads "${column}", but the \`table\` entry that ` +
          `declares "${declared.table}" lists no column "${column}". A declared table has the ` +
          `columns of its declaration. Add the column to the declaration, or read a declared column.`,
      });
    }
  }
}
