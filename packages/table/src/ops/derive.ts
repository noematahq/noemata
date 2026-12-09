import type { DataType } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { resolveDeriveEntry } from '@noemata/table/ops/entry.ts';

/**
 * A single derive entry. Either a pre-built {@link Column} spliced
 * in verbatim, or a per-row callable that produces the cell value.
 *
 * - `{ column }` — column length must match the source table's row
 *   count; type + metadata flow through.
 * - `{ fn, type?, meta? }` — fn receives `(row, index)` per row.
 *   `type` overrides the inferred Arrow output type; `meta` overrides
 *   the inherited per-column metadata.
 *
 * CEL expressions go through `evaluateCELColumn(compileCEL(expr),
 * table)` (sync) or `@expr/cel` (reactive) to produce the column
 * that's then handed in as `{ column }`. Keeps the Table op layer
 * orthogonal to the expression language.
 */
export type DeriveEntry =
  | { readonly column: Column }
  | {
      readonly fn: (row: Record<string, unknown>, index: number) => unknown;
      readonly type?: DataType;
      readonly meta?: ColumnMeta;
    };

/**
 * Add new columns to a table. Strictly additive — throws when an
 * entry name collides with an existing column (use {@link mapTable}
 * for in-place replacement).
 */
export function deriveTable(table: Table, entries: Readonly<Record<string, DeriveEntry>>): Table {
  const numRows = table.numRows;

  // Existing columns pass through with their wrapper identity preserved;
  // new columns are fresh, built from their resolved Arrow column + meta.
  const out: [string, Column][] = table
    .fields()
    .map((field): [string, Column] => [field.name, table.getChild(field.name)]);

  for (const [name, entry] of Object.entries(entries)) {
    if (table.hasColumn(name)) {
      throw new Error(
        `deriveTable: column "${name}" already exists. Use \`map\` to replace it in place.`,
      );
    }
    const resolved = resolveDeriveEntry('deriveTable', name, entry, table, numRows);
    out.push([name, new Column(resolved.column, resolved.meta)]);
  }

  return Table.fromColumns(out, table.meta, table.ordering);
}
