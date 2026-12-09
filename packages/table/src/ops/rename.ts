import { carryTimeMeta } from '@noemata/table/time_context.ts';
import type { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { renamedOrdering } from '@noemata/table/table_ordering.ts';

/**
 * Rename columns. `mapping` is `{ oldName: newName }`; columns
 * not mentioned pass through unchanged. Per-column metadata,
 * time-context pointers, row-order keys, and {@link Column} identity follow the rename
 * (the same wrapper moves to its new name). Throws if a source name is
 * missing or two renames collide on the same target.
 *
 * The time-context carry happens here rather than in the {@link Table}
 * constructor: the output schema alone cannot distinguish a renamed
 * column from a dropped one, so the constructor would prune a pointer
 * this mapping should move.
 */
export function renameTable(table: Table, mapping: Readonly<Record<string, string>>): Table {
  const renamedTargets = new Set<string>();
  const entries = table.fields().map((field): [string, Column] => {
    const newName = Object.prototype.hasOwnProperty.call(mapping, field.name)
      ? mapping[field.name]
      : field.name;
    if (renamedTargets.has(newName)) {
      throw new Error(`renameTable: collision on target name "${newName}"`);
    }
    renamedTargets.add(newName);
    return [newName, table.getChild(field.name)];
  });
  // Verify all rename sources existed.
  for (const oldName of Object.keys(mapping)) {
    if (!table.hasColumn(oldName)) {
      throw new Error(`renameTable: no column named "${oldName}"`);
    }
  }
  return Table.fromColumns(
    entries,
    carryTimeMeta(table.meta, { columns: entries.map(([name]) => name), renames: mapping }),
    renamedOrdering(table.ordering, mapping),
  );
}
