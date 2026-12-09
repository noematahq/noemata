import type { Column as ArrowColumn } from '@uwdata/flechette';
import { tableFromColumns } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeColumnValues, resolveCodecSpec } from '@noemata/table/value_codec.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import type { Aggregator } from '@noemata/table/ops/aggregator.ts';
import type { GroupedTable } from '@noemata/table/ops/groupby.ts';

/**
 * One output column of a {@link rollupTable}:
 *
 * - `column`: source column name to feed the aggregator. For aggregates
 *   that ignore the input (like `count`), the value is read but
 *   discarded — pass any existing column.
 * - `aggregator`: how to combine the per-group cells.
 */
export interface RollupSpec {
  readonly column: string;
  readonly aggregator: Aggregator;
}

/**
 * Aggregate a {@link GroupedTable} into one output row per group.
 * Output schema is `[...groupKeys, ...aggregationNames]`. Aggregator
 * output types come from the aggregator definition; no sample
 * inference. Per-column metadata is inherited for surviving group-key
 * columns and dropped for aggregate columns (callers re-attach via
 * {@link Table.withColumnMeta}); a time-context pointer at a column the
 * rollup does not emit is pruned by the {@link Table} constructor.
 */
export function rollupTable(
  grouped: GroupedTable,
  aggregations: Readonly<Record<string, RollupSpec>>,
): Table {
  const source = grouped.source;
  const aggEntries = Object.entries(aggregations);

  for (const [, spec] of aggEntries) {
    if (!source.hasColumn(spec.column)) {
      throw new Error(`rollupTable: no column named "${spec.column}"`);
    }
  }

  const fieldsByName = new Map(source.fields().map((f) => [f.name, f.type]));
  const keyArrowCols = grouped.keys.map((name) => ({
    name,
    col: source.getChild(name).toArrow(),
    type: fieldsByName.get(name)!,
  }));

  const numGroups = grouped.groups.length;

  // Surviving key columns keep their per-column meta; aggregates start
  // fresh (a value-preserving aggregate on a codec column re-attaches
  // the codec below).
  const nextColumnMeta: Record<string, ColumnMeta> = {};
  for (const name of grouped.keys) {
    const m = source.columnMeta[name];
    if (m) {
      nextColumnMeta[name] = m;
    }
  }

  // Key-column outputs: one cell per group, picked from the first
  // row in that group (any row works — they all share the key by
  // definition).
  const outCols: [string, ArrowColumn<unknown>][] = keyArrowCols.map(({ name, col, type }) => {
    const values = grouped.groups.map((g) => col.at(g.indices[0]));
    return [name, columnFromArrayWithBigIntExtraction(values, type)];
  });

  for (const [outName, spec] of aggEntries) {
    // Read inputs through the decode boundary so the aggregator sees the
    // logical value for a codec column, not its raw physical text.
    const srcCol = source.getChild(spec.column);
    const values: unknown[] = new Array(numGroups);
    for (let g = 0; g < numGroups; g += 1) {
      const { indices } = grouped.groups[g];
      let state = spec.aggregator.init();
      for (const i of indices) {
        state = spec.aggregator.step(state, srcCol.raw(i) as never);
      }
      values[g] = spec.aggregator.finalize(state);
    }
    // A value-preserving aggregate on a codec column (e.g. first/last,
    // whose output type matches the source's physical type) yields
    // logical values; re-encode through the source codec and carry the
    // tag so the result stays decodable.
    const srcCodec = source.columnMeta[spec.column]?.codec;
    if (srcCodec && spec.aggregator.outputType.typeId === fieldsByName.get(spec.column)!.typeId) {
      const { codec, config } = resolveCodecSpec(srcCodec);
      if (!codec.encode) {
        throw new Error(
          `rollupTable: column "${spec.column}" holds "${codec.name}"-codec values with no ` +
            `encoded form (a nested-table column) and cannot be aggregated — unnest it first`,
        );
      }
      outCols.push([
        outName,
        columnFromArrayWithBigIntExtraction(
          encodeColumnValues(codec, values, config),
          codec.canonicalPhysicalType,
        ),
      ]);
      nextColumnMeta[outName] = { codec: srcCodec };
    } else {
      outCols.push([
        outName,
        columnFromArrayWithBigIntExtraction(values, spec.aggregator.outputType),
      ]);
    }
  }

  return Table.fromArrow(tableFromColumns(outCols))
    .withMeta(source.meta)
    .withColumnMeta(nextColumnMeta);
}
