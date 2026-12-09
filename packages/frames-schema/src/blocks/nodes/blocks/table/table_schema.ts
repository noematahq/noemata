import { ts } from '@noemata/tinyschema';
import {
  asExpressibleSchema,
  expressibleBooleanSchema,
  expressibleDataTableSchema,
  expressibleNumberSchema,
  expressibleQueryValueExpressionTextSchema,
  type Expressible,
  type ExpressibleBoolean,
  type ExpressibleDataTable,
  type ExpressibleNumber,
  type ExpressibleQueryValueExpressionText,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleRowTriggerSchema,
  type ExpressibleRowTrigger,
} from '@noemata/frames-schema/blocks/nodes/row_trigger.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { vizEmptySchema } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import {
  blockDeferSchema,
  type BlockDefer,
} from '@noemata/frames-schema/blocks/nodes/blocks/defer.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';
import type { VizProps } from '../panel/panel_props.ts';
import { vizPropsSchema } from '../panel/panel_props.ts';
import { asSchema, type As } from '../with_as.ts';
import { tableColumnSchema, type TableColumn } from '../cell_column.ts';

/**
 * The named outputs `@block/table` can publish into its subtree via `as`. All
 * three are `Table`s, so a descendant can bind any of them by field with
 * `@expr/get` or consume it whole (e.g. `@block/kv from: "selected"`):
 * - `selected` — the clicked row, as a single-row `Table` (null until a row is
 *   clicked).
 * - `visible` — the displayed page, with any landed `defer` columns joined in.
 * - `all` — the full unbounded result set of `from` alone (`defer` columns are
 *   not joined into it). Runs a full scan; only materialized when a descendant
 *   actually binds it.
 */
export const TABLE_OUTPUTS = ['visible', 'selected', 'all'] as const;
export type TableOutput = (typeof TABLE_OUTPUTS)[number];

/** The output a bare-string `as` publishes — the clicked row. */
export const TABLE_PRIMARY_OUTPUT: TableOutput = 'selected';

/**
 * How the table sizes its body height.
 *
 * - `fixed` (default) — the body reserves a stable height for a full page
 *   (page size × row height in pagination mode), so a short last page keeps
 *   a full page's footprint instead of shrinking.
 * - `auto` — the body sizes to its content, so the table is exactly as tall
 *   as the rows it renders. With `overflow: { scroll: {} }` the body has no
 *   height cap either, so every row renders and the surface around the table
 *   scrolls.
 *
 * Reserving a footprint only makes sense in a sized slot, so a table rendered on
 * a document surface (a notebook) sizes to its content whichever value it
 * carries.
 */
export type TableHeight = 'auto' | 'fixed';

export const tableHeightSchema = ts.exact<TableHeight>()(
  blocksDocument.def('TableHeight', ts.string(['auto', 'fixed'])),
);

/**
 * How many line-heights a body row occupies.
 *
 * - `'1'` — one line per row (the default single-line layout).
 * - `'1.5'` — one-and-a-half lines per row, enough vertical room for each
 *   cell to render a value with a `subtitle` beneath it.
 * - `'auto'` — pick `'1.5'` when any column carries a `subtitle`, else
 *   `'1'`.
 *
 * Scales both the body-row height and the header-row height per density
 * (comfortable 48px / condensed 32px at `'1'`), so the row-height ratio is
 * preserved in every density.
 */
export type TableRowHeight = 'auto' | '1' | '1.5';

export const tableRowHeightSchema = ts.exact<TableRowHeight>()(
  blocksDocument.def('TableRowHeight', ts.string(['auto', '1', '1.5'])),
);

/**
 * Overflow strategy for tables whose result set is larger than the
 * viewport. External variant — exactly one mode is active. When the
 * block omits `overflow`, the reducer defaults to `pagination: {}`;
 * there is no un-paginated, un-scrollable mode.
 *
 * - `pagination` — slice the result with `LIMIT/OFFSET` (via a
 *   wrapping `@expr/unbound_query`) and render an
 *   `@element/pagination` control below the body. A separate
 *   `count()` query drives total page count.
 * - `scroll` — render every row inside a vertically-scrollable
 *   body, capped at a fixed height unless `content_height` is `auto`.
 *   Edges are surfaced on the element via `onScrollTop` /
 *   `onScrollBottom` listeners; no LIMIT or count query.
 */
export type TableOverflow =
  { pagination: TableOverflowPagination } | { scroll: TableOverflowScroll };

export interface TableOverflowPagination {
  /**
   * Rows per page: a number, or a bindable expression — a writable binding
   * makes it externally controllable; defaults to in-memory `@expr/state`
   * seeded with 10.
   */
  page_size?: ExpressibleNumber;
  /**
   * Bindable active (zero-based) page index. A writable binding makes the
   * page externally controllable (read-only → navigation disabled);
   * defaults to in-memory `@expr/state` seeded with 0. Reset to 0 whenever
   * `from`, `page_size`, or `sort` changes. Expression-only (no literal):
   * pagination controls write this binding.
   */
  page?: Expression;
}

const tableOverflowPaginationSchema = ts.exact<TableOverflowPagination>()(
  blocksDocument.def(
    'TableOverflowPagination',
    ts.object(
      {
        page_size: expressibleNumberSchema,
        page: ts.lazy(() => expressionSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

interface TableOverflowScroll {}

const tableOverflowScrollSchema = ts.exact<TableOverflowScroll>()(
  blocksDocument.def('TableOverflowScroll', ts.object({}, { additionalProperties: false })),
);

export const tableOverflowSchema = ts.exact<TableOverflow>()(
  blocksDocument.def(
    'TableOverflow',
    ts.taggedUnion([
      ts.robject({ pagination: tableOverflowPaginationSchema }, { additionalProperties: false }),
      ts.robject({ scroll: tableOverflowScrollSchema }, { additionalProperties: false }),
    ]),
  ),
);

/**
 * Interactive single-column sort. When set, the table's column headers
 * become clickable: clicking an unsorted column sorts it `ASC`,
 * re-clicking the active column flips the direction. The active column
 * and direction are pushed down to the data layer as an
 * `@expr/unbound_query` `order_by` clause.
 *
 * `column` / `direction` are bindable — they resolve to writable values
 * (defaulting to in-memory `@expr/state`), so the sort can be shared with,
 * or driven by, the surrounding context (e.g. `@expr/url_state`). A
 * read-only binding shows a fixed sort with inert headers. Both start
 * `undefined` (no column sorted, no indicator) until the user clicks a
 * header or the binding is seeded.
 */
export interface TableSortOptions {
  /** Bindable active sorted column id. */
  column?: Expression;
  /** Bindable active sort direction (`'ASC'` | `'DESC'`). */
  direction?: Expression;
  /** Whether sorting is enabled. Defaults to `true`. */
  enabled?: ExpressibleBoolean;
}

export const tableSortOptionsSchema = ts.exact<TableSortOptions>()(
  blocksDocument.def(
    'TableSortOptions',
    ts.object(
      {
        column: ts.lazy(() => expressionSchema),
        direction: ts.lazy(() => expressionSchema),
        enabled: expressibleBooleanSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/**
 * A `defer` entry — shared with every block whose `defer` follows the same
 * shape. See {@link BlockDefer}.
 *
 * The table's take on it: the entry's `from` is evaluated with the table's
 * own `visible` output in scope, so a query may bound itself to the
 * displayed page (e.g. `where: "Sid IN (SELECT Sid FROM visible)"`) — or
 * ignore it and load the whole window once, serving every page flip from
 * memory. Columns that only exist in a defer entry render a pending
 * placeholder until it lands, are not sortable (sorting runs over `from`
 * before the join), and don't offer cell filters (a table-local predicate
 * wraps the `from` query, which doesn't have them).
 */
export type TableDefer = BlockDefer;

/**
 * The columns a table displays, as an ordered list of column keys (each
 * column's `id`; see {@link CellColumnBase.id} for the defaults). Bindable: a
 * writable binding (`@expr/state`, `@expr/local_state`, `@expr/url_state`)
 * takes the user's hide, show and reorder actions; a literal list pins the
 * columns and shows no controls.
 */
type TableDisplayedColumns = Expressible<string[]>;

const tableDisplayedColumnsSchema = ts.exact<TableDisplayedColumns>()(
  asExpressibleSchema('TableDisplayedColumns', ts.array(ts.string())),
);

export interface BlockTableInput extends VizProps {
  from: ExpressibleDataTable;
  columns?: TableColumn[];
  /**
   * Which columns to display, in which order, by key. Omitted, the table
   * displays every column in authored order and keeps the user's changes in
   * private in-memory state. Keys that name no column are ignored; a list
   * that leaves nothing displayed falls back to the authored columns. See
   * {@link TableDisplayedColumns}.
   */
  displayed_columns?: TableDisplayedColumns;
  /**
   * What activating a row does: `click` opens a row-scoped triggerable,
   * `link` makes the row a real anchor, and `peek` does both. Rows are
   * non-interactive when omitted. See {@link ExpressibleRowTrigger}.
   */
  row_trigger?: ExpressibleRowTrigger;
  /** Render the table in a compact, denser layout. Defaults to `false`. */
  compact?: ExpressibleBoolean;
  /**
   * How the body sizes its height. `fixed` (default) reserves a full
   * page's height; `auto` sizes to content — the panel's `height` sizes the
   * card around it. Ignored in a notebook, which always sizes to content.
   * See {@link TableHeight}.
   */
  content_height?: TableHeight;
  /**
   * Row-height ratio for body rows and the header row. Defaults to `'auto'`,
   * which picks `'1.5'` when any column carries a `subtitle` (see
   * {@link CellColumnValue.subtitle}), else `'1'`. Set explicitly to force a
   * ratio regardless of what the columns declare. See {@link TableRowHeight}.
   */
  row_height?: TableRowHeight;
  /**
   * How to handle result sets larger than the viewport. Defaults to
   * `pagination: {}`.
   */
  overflow?: TableOverflow;
  /**
   * Interactive column sorting. Omit to leave headers non-interactive
   * and the result unsorted.
   */
  sort?: TableSortOptions;
  /**
   * Authored empty state — a one-line reason (and optional CTA block)
   * replacing the default "No rows" when the result has no rows. See
   * {@link VizEmpty}.
   */
  empty?: VizEmpty;
  /**
   * Publish this table's named outputs into its subtree context, so a
   * `click` drawer (or a cell/link block) can bind them by name. Additive —
   * it changes nothing about how the table renders. Outputs: `selected` (the
   * clicked row), `visible` (the displayed page), `all` (the full result
   * set). A bare string publishes the primary output (`selected`) under that
   * key. See {@link As} and {@link TABLE_OUTPUTS}.
   */
  as?: As<TableOutput>;
  /**
   * Deferred column sets, keyed by a descriptive name. `from` defines the
   * rows (identity, count, sort); each defer entry loads separately and
   * fills its columns in when it lands, without blocking the initial
   * render. See {@link TableDefer}.
   */
  defer?: Record<string, TableDefer>;
  /**
   * Row-level background tint. A SQL expression whose per-row value is a
   * {@link BackgroundColor} tone name (`'success'`, `'warning'`, `'error'`,
   * `'muted'`, `'info'`, `'default'`, `'inverted'`); the tint applies to every
   * cell in the row unless the cell's column carries its own
   * `background_color`, which wins. The expression is spliced into the source
   * query as an aliased select item, so the tone is computed by the database
   * (or the in-memory planner) alongside the row data. A row whose value does
   * not name a known tone renders no tint and warns to the console once per
   * unrecognised value.
   */
  background_color?: ExpressibleQueryValueExpressionText;
}

const blockTableInputSchema = ts.exact<BlockTableInput>()(
  blocksDocument.def(
    'BlockTableInput',
    ts.allOf(
      [
        vizPropsSchema,
        ts.object(
          {
            from: expressibleDataTableSchema,
            columns: ts.array(tableColumnSchema),
            displayed_columns: tableDisplayedColumnsSchema,
            row_trigger: ts.lazy(() => expressibleRowTriggerSchema),
            compact: expressibleBooleanSchema,
            content_height: tableHeightSchema,
            row_height: tableRowHeightSchema,
            overflow: tableOverflowSchema,
            sort: tableSortOptionsSchema,
            empty: ts.lazy(() => vizEmptySchema),
            as: asSchema(TABLE_OUTPUTS),
            defer: ts.object({}, { additionalProperties: blockDeferSchema, minProperties: 1 }),
            background_color: expressibleQueryValueExpressionTextSchema,
          },
          { required: ['from'] },
        ),
      ],
      { unevaluatedProperties: false },
    ),
  ),
);

export type BlockTable = {
  '@block/table': BlockTableInput;
};

export const blockTableSchema = ts.exact<BlockTable>()(
  blocksDocument.def(
    'BlockTable',
    ts.robject({
      '@block/table': blockTableInputSchema,
    }),
  ),
);
