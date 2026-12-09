import { q } from '@noemata/sql/query_node.ts';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter, getNumberFormatter } from '@noemata/format/format_utils.ts';
import type { Filter } from './filter_context.ts';

/**
 * A numeric interval in data space, as resolved by whatever selected it (a
 * brushed axis today). Half-open by default — adjacent buckets of a grid must
 * not double-count — with the closed form for discrete values a selection
 * covers whole (`Core` 2 through 5).
 */
export interface ValueRange {
  /** Inclusive lower bound. */
  start: number;
  /** Upper bound, or `null` for unbounded above (the top bucket of an open-ended grid). */
  end: number | null;
  /** Whether `end` is part of the range (`<=` rather than `<`). */
  endInclusive: boolean;
}

/** A range predicate to register with the surrounding `FilterContext`. */
export interface RangeFilterRequest extends ValueRange {
  /**
   * The view column / scalar-binding name to filter on. Referenced by
   * {@link q.uncached.ident} so it resolves against view scalar bindings through the
   * same CSE pipeline as a table-level WHERE.
   */
  column: string;
  /** Formats the bounds in the pill label — normally the axis's own format. */
  format?: Format;
  /** Restrict the predicate to specific view table identifiers. */
  tables?: string[];
}

/** Human-readable pill text for a range predicate. */
export function rangeFilterLabel(request: RangeFilterRequest): string {
  const { column, start, end, endInclusive, format } = request;
  const formatValue = format ? getFormatter(format) : getNumberFormatter();
  if (end === null) {
    return `${column} ≥ ${formatValue(start)}`;
  }
  if (endInclusive && end === start) {
    return `${column} = ${formatValue(start)}`;
  }
  return `${column} ${formatValue(start)} – ${formatValue(end)}`;
}

/**
 * Build the {@link Filter} for a range predicate — `column >= start` plus an
 * upper bound when the range is bounded, with both bounds bound as typed
 * parameters and the column emitted via {@link q.uncached.ident} (so it resolves against
 * view scalar bindings through the CSE pipeline).
 */
export function buildRangeFilter(request: RangeFilterRequest): Filter {
  const { column, start, end, endInclusive, tables } = request;
  const lower = q.uncached.binary(
    q.uncached.ident(column),
    { greater_than_or_equal: {} },
    q.uncached.param(`${column}_start`, start, 'float64'),
  );
  const upper =
    end === null
      ? undefined
      : q.uncached.binary(
          q.uncached.ident(column),
          endInclusive ? { less_than_or_equal: {} } : { less_than: {} },
          q.uncached.param(`${column}_end`, end, 'float64'),
        );
  return {
    expression: upper === undefined ? lower : q.uncached.binary(lower, { and: {} }, upper),
    label: rangeFilterLabel(request),
    ...(tables?.length ? { tables } : {}),
  };
}
