import type { Column as ArrowColumn } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { buildInferredColumn } from '@noemata/table/build_inferred_column.ts';
import type { Table } from '@noemata/table/table.ts';
import {
  encodeColumnValues,
  resolveCodecSpec,
  type ColumnCodecSpec,
} from '@noemata/table/value_codec.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import type { DeriveEntry } from '@noemata/table/ops/derive.ts';

/**
 * The materialized form of a single derive/map entry: an Arrow
 * column of the right length plus optional metadata. Shared by
 * {@link deriveTable} and {@link mapTable}.
 */
export interface ResolvedEntry {
  readonly column: ArrowColumn<unknown>;
  readonly meta: ColumnMeta | undefined;
}

/**
 * Materialize one derive/map entry into an Arrow column.
 *
 * - `{ column }` — pre-built column; validates length matches the
 *   source table.
 * - `{ fn, type?, meta? }` — per-row callable; produces logical values
 *   into an array, then builds the Arrow column. If a codec applies
 *   (the entry's `meta.codec`, else `inheritedCodec`), the values are
 *   encoded through it to the codec's physical type; otherwise the
 *   column is built with `type` or inferred via
 *   {@link buildInferredColumn}.
 *
 * `inheritedCodec` lets `map` re-encode a replaced column's fn output
 * through the column's existing codec (so a codec column stays one).
 * It is ignored for `{ column }` entries, which are already physical
 * and self-describing.
 *
 * `opName` flows into error messages so the caller knows which op
 * raised.
 */
export function resolveDeriveEntry(
  opName: string,
  name: string,
  entry: DeriveEntry,
  table: Table,
  numRows: number,
  inheritedCodec?: ColumnCodecSpec,
): ResolvedEntry {
  if ('column' in entry) {
    if (entry.column.length !== numRows) {
      throw new Error(
        `${opName}: column "${name}" has length ${entry.column.length} but table has ${numRows} rows`,
      );
    }
    return {
      column: entry.column.toArrow(),
      meta:
        entry.column.meta && Object.keys(entry.column.meta).length > 0
          ? entry.column.meta
          : undefined,
    };
  }
  // Resolve the codec before the row loop so an opaque column (a codec
  // with no encoded form, e.g. `table`) refuses up front with the op and
  // column named, instead of after computing every row.
  const codecSpec = entry.meta?.codec ?? inheritedCodec;
  const resolved = codecSpec ? resolveCodecSpec(codecSpec) : undefined;
  if (resolved && !resolved.codec.encode) {
    throw new Error(
      `${opName}: column "${name}" holds "${resolved.codec.name}"-codec values with no encoded form ` +
        `(a nested-table column) and cannot be rewritten in place — unnest it first`,
    );
  }
  const values: unknown[] = new Array(numRows);
  let i = 0;
  for (const row of table) {
    values[i] = entry.fn(row, i);
    i += 1;
  }
  let column: ArrowColumn<unknown>;
  if (resolved) {
    column = columnFromArrayWithBigIntExtraction(
      encodeColumnValues(resolved.codec, values, resolved.config),
      resolved.codec.canonicalPhysicalType,
    );
  } else {
    column = entry.type
      ? columnFromArrayWithBigIntExtraction(values, entry.type)
      : buildInferredColumn(values);
  }
  return { column, meta: resolvedFnMeta(entry.meta, codecSpec) };
}

/**
 * Metadata for a resolved `{ fn }` column. Carries the entry's own meta
 * and, when a codec was applied, pins `codec` to match the encoded
 * bytes (so the tag never drifts from the physical representation).
 */
function resolvedFnMeta(
  entryMeta: ColumnMeta | undefined,
  codecSpec: ColumnCodecSpec | undefined,
): ColumnMeta | undefined {
  if (codecSpec) {
    return { ...entryMeta, codec: codecSpec };
  }
  return entryMeta && Object.keys(entryMeta).length > 0 ? entryMeta : undefined;
}
