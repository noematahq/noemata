import type { Format } from '@noemata/format/format.ts';
import type { TimeContext } from '@noemata/table/time_context.ts';
import type { TableOrderKey } from '@noemata/table/table_ordering.ts';
import type { TableSource } from '@noemata/table/table_source.ts';
import type { ColumnCodecSpec } from '@noemata/table/value_codec.ts';

/**
 * Sidecar metadata carried alongside a value. An open extension map:
 * most keys are project-specific, never participate in structural type
 * checks or operator dispatch, and are merged latest-wins at the
 * renderer / consumer boundary.
 *
 * The base type carries no interpreted keys; each boundary extends it
 * with the reserved keys it owns — {@link ColumnMeta} (`codec`, `format`,
 * `label`) and {@link TableMeta} (`source`, `time`) — so no key leaks onto
 * the level where it's meaningless.
 */
export interface ValueMeta {
  [key: string]: unknown;
}

/**
 * Column- / cell-level metadata ({@link import("./column.ts").Column},
 * {@link import("./scalar.ts").Scalar}, and a table's `columnMeta`).
 *
 * Reserved key `codec` — names a {@link import("./value_codec.ts").ValueCodec}
 * controlling (de)serialization between the column's physical Arrow form
 * and its logical value. Engaged at the `Column` boundary: decoded
 * lazily on read, encoded at construction.
 *
 * Reserved keys `format` and `label` — how the column's values read and
 * what the column is called, as the view declared them. Stamped at the
 * query boundary by
 * {@link applyColumnPresentation},
 * and read by the blocks that render the column when they have nothing
 * authored of their own.
 */
export interface ColumnMeta extends ValueMeta {
  /**
   * The codec controlling (de)serialization, if any — a self-contained
   * {@link ColumnCodecSpec}: a bare name (`'json'`), or an external variant
   * carrying the codec's own config (`{ table: NestedTableMeta }`), so a
   * parametric codec's tag and parameters cannot drift apart.
   */
  codec?: ColumnCodecSpec;
  /**
   * How this column's values read — the `format` of the view scalar the
   * column projects. A block's own `format` overrides it.
   */
  format?: Format;
  /**
   * The column's display name — the `title` of the view scalar the column
   * projects. A block's own `title` / `label` overrides it.
   */
  label?: string;
}

/**
 * The `table` codec's config: what a nested column's sub-tables restore —
 * the source table's meta plus the nested fields' column meta. The codec
 * applies both to every decoded sub-table, and `unnestTable` restores the
 * field meta onto unpacked columns — so formats, codecs, and provenance
 * survive the nest round-trip even though the physical struct carries none
 * of them.
 */
export interface NestedTableMeta {
  meta: TableMeta;
  columnMeta: Readonly<Record<string, ColumnMeta>>;
}

/**
 * Table-level metadata ({@link import("./table.ts").Table.meta}).
 *
 * Reserved key `source` — the {@link TableSource} provenance tree behind
 * the table, surfaced via {@link import("./table.ts").Table.source}. It
 * rides along the table-level `meta` so it propagates through every
 * metadata-preserving transform for free; combining operators
 * (join/cross) overwrite it with a `memory` node.
 *
 * Reserved key `time` — the {@link TimeContext} the rows were produced
 * under, set via {@link import("./table.ts").Table.withTimeContext}. It
 * rides along `meta` the same way; operators that rename or drop columns
 * carry its column pointers through
 * {@link import("./time_context.ts").carryTimeMeta}, and combining
 * operators keep the left table's context.
 *
 * Reserved key `ordering` — the keys the rows are sorted by, set via
 * {@link import("./table.ts").Table.withOrdering}. The {@link
 * import("./table.ts").Table} constructor drops it unless the caller passes
 * it explicitly, so only operators that keep the row order carry it.
 */
export interface TableMeta extends ValueMeta {
  /** Table-level provenance tree; see {@link import("./table.ts").Table.source}. */
  source?: TableSource;
  /** The window, bucket grid, and time columns of this result; see {@link TimeContext}. */
  time?: TimeContext;
  /** The keys the rows are sorted by; see {@link TableOrderKey}. */
  ordering?: readonly TableOrderKey[];
}

/**
 * The empty metadata sentinel, shared across every level. Typed as the
 * intersection so it satisfies {@link TableMeta}, {@link ColumnMeta}, and
 * the base {@link ValueMeta} defaults alike; referentially stable so
 * callers can identity-check against it.
 */
export const EMPTY_META: TableMeta & ColumnMeta = Object.freeze({});

export function mergeMeta<T extends ValueMeta>(base: T, overlay: Partial<T> | undefined): T {
  if (!overlay) {
    return base;
  }
  return { ...base, ...overlay };
}
