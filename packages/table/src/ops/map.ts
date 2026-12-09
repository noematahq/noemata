import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import { resolveDeriveEntry } from '@noemata/table/ops/entry.ts';
import type { DeriveEntry } from '@noemata/table/ops/derive.ts';
import { orderingPrefix } from '@noemata/table/table_ordering.ts';

/**
 * Replace existing columns in-place. Each entry name must match an
 * existing column; the new column keeps the original schema
 * position. Use `map` for destructive transforms (null-fill, value
 * remap, type coercion); {@link deriveTable} rejects collisions.
 *
 * Entry shape matches {@link DeriveEntry}. A mapped fn entry may
 * reference its own column via the `row` argument; existing
 * per-column metadata carries through unless the entry supplies a
 * new `meta`. The `codec` key is the exception: it describes the
 * physical bytes, which `map` replaces, so it follows the new column
 * (an `fn` over a codec column re-encodes through that codec; a
 * `column` entry brings its own) rather than being inherited.
 */
export function mapTable(table: Table, entries: Readonly<Record<string, DeriveEntry>>): Table {
  const numRows = table.numRows;

  // A replaced column's `codec` must describe its NEW bytes, so it comes
  // from the entry's resolution (an `fn` re-encodes through the inherited
  // codec; a `column` is self-describing) — never inherited. Other
  // inherited meta (format, label, …) is preserved unless overridden.
  const replaced = new Map<string, Column>();
  for (const [name, entry] of Object.entries(entries)) {
    if (!table.hasColumn(name)) {
      throw new Error(
        `mapTable: column "${name}" does not exist. Use \`derive\` to add new columns.`,
      );
    }
    const inheritedCodec = 'column' in entry ? undefined : table.columnMeta[name]?.codec;
    const resolved = resolveDeriveEntry('mapTable', name, entry, table, numRows, inheritedCodec);
    const base = withoutCodec(table.columnMeta[name]);
    const merged = resolved.meta ? { ...base, ...resolved.meta } : base;
    replaced.set(name, new Column(resolved.column, merged));
  }

  // Non-replaced columns pass through with wrapper identity preserved.
  const out: [string, Column][] = table.fields().map((field): [string, Column] => {
    const replacement = replaced.get(field.name);
    return replacement ? [field.name, replacement] : [field.name, table.getChild(field.name)];
  });

  // The rows stay sorted by the keys before the first replaced key column.
  return Table.fromColumns(
    out,
    table.meta,
    orderingPrefix(table.ordering, (column) => !replaced.has(column)),
  );
}

/** Strip the `codec` key — it must follow the physical bytes, not be inherited. */
function withoutCodec(meta: ColumnMeta | undefined): ColumnMeta | undefined {
  if (!meta || meta.codec === undefined) {
    return meta;
  }
  const { codec: _codec, ...rest } = meta;
  return Object.keys(rest).length > 0 ? rest : undefined;
}
