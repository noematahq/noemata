import dropEmpty from 'lodash-es/compact.js';
import uniq from 'lodash-es/uniq.js';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ExpressionStructuredSelect } from '@noemata/frames-schema/blocks/nodes/expressions/query/expression_structured_query.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ChannelSpec } from '@noemata/frames-schema/blocks/nodes/blocks/channel/channel.ts';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  PLOT2_CHANNEL_KEYS,
  type PlotChannel,
  type PlotMarkData,
  type PlotMarkType,
  type ResolvedMarkChannels,
  type ResolvedPlotScalelessMark,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';

/**
 * Builds the data-source expression for one `@block/plot` mark, or `undefined`
 * when the mark needs no data (every channel is a constant — e.g. a fixed-value
 * threshold rule).
 *
 * Channels are classified uniformly: a `string` is a column/expression, a
 * `number` or `{ literal }` is a constant (kept out of the query and rendered
 * directly). The mark's `from` then decides what the column channels mean:
 *
 * - **View table** — channels are SQL scalar expressions and this constructs
 *   the query. The value axis (`y` for `*_y`, `x` for `*_x`, `color` for `cell`)
 *   is the measure (SELECT only); every other column channel is a dimension
 *   (SELECT + GROUP BY). An *implicit* time domain yields an
 *   `@expr/timeseries_query` (whose compiler injects `_time_bucket`); an
 *   *explicit* domain yields a grouped `@expr/query`. `rule` has no positional
 *   domain (a whole-window aggregate); `dot` has no measure (raw rows). Columns
 *   are selected **value-as-name** — the raw expression text is the output
 *   column id, so the lowering reads each channel back by its own text.
 *
 * - **Anything else** (a context key, a query expression, inline data) — `from`
 *   resolves to a `Table` and channels are plain column names. No query is
 *   constructed unless `where` / `order_by` / `limit` are present, in which case
 *   they wrap the resolved table in an `@expr/query` (the engine runs it in
 *   memory, or ships the table to the database for a `WHERE`).
 */
export function buildMarkQuery(
  mark: ResolvedPlotScalelessMark,
  {
    isViewTable,
    compact = false,
  }: { isViewTable: (tableName: string) => boolean; compact?: boolean },
): Expression | undefined {
  const { type, value } = fromExternalVariant(mark) as {
    type: PlotMarkType;
    value: PlotMarkValue;
  };
  const { from } = value;

  // A constant-only mark (no `from`, or no channel references a column) needs no
  // data; the lowering renders it from its literal channels.
  if (from === undefined || !hasColumnChannels(value)) {
    return undefined;
  }

  if (typeof from === 'string' && isViewTable(from)) {
    return buildViewTableQuery(type, value, from, compact);
  }
  return buildResolvedQuery(from, value);
}

/** The mark's value as a flat superset of every channel key, read structurally. */
type PlotMarkValue = ResolvedMarkChannels;

/** Every channel key, in SELECT / GROUP BY order — shared with the schema. */
const CHANNEL_KEYS = PLOT2_CHANNEL_KEYS;

/** Mode A: channels are SQL expressions — construct the SELECT / GROUP BY. */
function buildViewTableQuery(
  type: PlotMarkType,
  value: PlotMarkValue,
  from: string,
  compact: boolean,
): Expression {
  const shape = PLOT2_MARK_META[type];
  const measures = shape.value ? valueColumns(value[shape.value]) : [];
  const domainColumn = shape.domain ? channelColumn(asSpec(value[shape.domain])) : undefined;

  // Every column channel except the measure is a dimension.
  const dimensions = uniq(
    dropEmpty(
      CHANNEL_KEYS.filter((key) => key !== shape.value).map((key) =>
        channelColumn(asSpec(value[key])),
      ),
    ),
  );

  const grouped = measures.length > 0;
  const body: ExpressionStructuredSelect = {
    from,
    select: oneOrMany(uniq([...dimensions, ...measures])),
  };
  if (grouped && dimensions.length > 0) {
    body.group_by = oneOrMany(dimensions);
  }
  applyShaping(body, {
    where: value.where,
    orderBy: resolveOrderBy(type, domainColumn, measures, value.order_by),
    limit: value.limit,
  });

  // Implicit time domain over a view table buckets by `_time_bucket` (injected
  // by the timeseries compiler); an explicit domain groups by that expression.
  const timeseries = grouped && shape.domain !== undefined && domainColumn === undefined;
  if (!timeseries) {
    return expr('@expr/query', body);
  }
  // `compact` (a sparkline) coarsens the time buckets — few points needed. Only
  // a timeseries takes a resolution: on a query grouped by an authored
  // expression it would inject a bucket nothing selects and re-window rows the
  // author asked for by category.
  return expr('@expr/timeseries_query', compact ? { ...body, resolution: 'low' as const } : body);
}

/** Mode B: resolve `from` to a table; shape it only if `where`/`order_by`/`limit` are set. */
function buildResolvedQuery(from: ExpressibleDataTable, value: PlotMarkValue): Expression {
  const { where, order_by: orderBy, limit } = value;
  if (where === undefined && orderBy === undefined && limit === undefined) {
    return toDataTableExpression(from);
  }
  const fromSource = typeof from === 'string' ? from : toDataTableExpression(from);
  const body: ExpressionStructuredSelect = { from: fromSource };
  applyShaping(body, { where, orderBy, limit });
  return expr('@expr/query', body);
}

interface MarkDataShaping {
  where?: PlotMarkData['where'];
  orderBy?: PlotMarkData['order_by'];
  limit?: PlotMarkData['limit'];
}

/**
 * A ranked bar — a single measure over an explicit category — sorts by the
 * measure descending unless the author ordered it. Other marks (and
 * time-bucketed bars) keep the author's `order_by` as-is.
 *
 * The sort is a value **expression**, not the `{ column: 'DESC' }` dict: that
 * dict is how a sortable table names a column it was told to sort by, so its
 * key compiles to a quoted identifier. A measure is usually an aggregate
 * (`count()`, `avg(DurationMs)`) and channels are selected value-as-name
 * without an alias, so there is no such identifier to resolve — the database
 * rejects the query. Ordering by the expression itself works for both an
 * aggregate and a bare column.
 */
function resolveOrderBy(
  type: PlotMarkType,
  explicitDomain: string | undefined,
  measures: string[],
  authored: PlotMarkData['order_by'],
): PlotMarkData['order_by'] {
  if (authored !== undefined) {
    return authored;
  }
  const isBar = type === 'bar_y' || type === 'bar_x';
  if (isBar && explicitDomain !== undefined && measures.length === 1) {
    return [measures[0]!, { desc: {} }];
  }
  return undefined;
}

function applyShaping(
  body: ExpressionStructuredSelect,
  { where, orderBy, limit }: MarkDataShaping,
): void {
  if (where !== undefined) {
    body.where = where;
  }
  if (orderBy !== undefined) {
    body.order_by = orderBy;
  }
  if (limit !== undefined) {
    body.limit = limit;
  }
}

/** Whether any channel (including a value list) references a column rather than a constant. */
function hasColumnChannels(value: PlotMarkValue): boolean {
  return CHANNEL_KEYS.some((key) => valueColumns(value[key]).length > 0);
}

/** A channel that resolves to a SQL column/expression, or `undefined` for a constant. */
function channelColumn(spec: ChannelSpec | undefined): string | undefined {
  return typeof spec === 'string' ? spec : undefined;
}

/** The SQL columns/expressions of a (possibly list-valued) channel, dropping constants. */
function valueColumns(channel: PlotChannel | undefined): string[] {
  if (channel === undefined) {
    return [];
  }
  const specs = Array.isArray(channel) ? channel : [channel];
  return specs.filter((spec): spec is string => typeof spec === 'string');
}

/** Narrow a structurally-read channel (some keys are list-capable) to a single spec. */
function asSpec(channel: PlotChannel | undefined): ChannelSpec | undefined {
  return Array.isArray(channel) ? undefined : channel;
}

/** Collapse a one-item list to its single value (`select: 'x'` vs `select: ['x','y']`). */
function oneOrMany<T>(items: T[]): T | T[] {
  return items.length === 1 ? items[0]! : items;
}
