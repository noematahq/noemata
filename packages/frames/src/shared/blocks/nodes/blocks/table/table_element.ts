import type { ScopedFieldFilterRequest } from '@noemata/frames-schema/blocks/field_filter.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { TableLocalFilter } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_local_filter.ts';
import { type TableRowHeight } from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';

/**
 * Sort affordance handed to the table element. Present iff the block
 * was given a `sort` slot and sorting is enabled.
 */
export interface ElementTableSort {
  /** Active sorted column id, or `undefined` when nothing is sorted. */
  column?: string;
  /** Active direction, or `undefined` when nothing is sorted. */
  direction?: TableSortDirection;
  /**
   * Sortable column id per header, aligned to `children.header`. `null`
   * marks a non-sortable header (template / block columns without a
   * `column`) — its header stays inert.
   */
  columns: Array<string | null>;
  /**
   * Sort by `column`. Sorts `ASC` when `column` is not the active one,
   * otherwise flips the active direction. Absent when the sort binding is
   * read-only — headers stay inert (the indicator still shows).
   */
  onSort?: (column: string) => void;
}

/** One column the columns menu can show or hide. */
interface ElementTableColumn {
  id: string;
  title: string;
}

/**
 * Column controls: the displayed columns, every column, and the writer. The
 * table element carries them for its header menus and drag reorder; the
 * column selector element carries them for its menu. Present iff the block's
 * `displayed_columns` binding is writable.
 */
export interface ElementTableColumns {
  /** The displayed columns in display order, aligned to `children.header`. */
  displayed: ElementTableColumn[];
  /** Every column, in authored order. */
  available: ElementTableColumn[];
  /**
   * Replace the displayed keys and their order. `undefined` restores the
   * authored columns.
   */
  onChange: (displayed: string[] | undefined) => void;
}

/**
 * The column selector: a button opening a menu of every column with a
 * checkbox each and a reset. The table reducer hands it to the enclosing
 * panel's header when the panel has one, and otherwise renders it in the
 * table's own header row (`children.columns`).
 */
export type ElementColumnSelector = {
  '@element/column_selector': ElementTableColumns;
};

/**
 * Element output for `@element/table`.
 *
 * Uses structured children — `header` is an array of blocks (one per
 * column title), `rows` is an array of per-row records keyed by
 * `tableCellKey`, and
 * `detail` is `null` when no row is expanded, or a single
 * `@block/context`-wrapped triggerable (e.g. an `@block/drawer`) when
 * a row has been clicked. The reducer keeps the drawer's open subject
 * coupled to its own selection state — when the drawer writes `false`
 * to the subject on close, the reducer drops the selection and
 * `detail` returns to `null`.
 *
 * The triggerable's component (e.g. `@element/drawer`) portals its
 * surface, so the table component just renders `detail` somewhere in
 * the React tree when it's present.
 */
export interface ElementTableInput {
  /**
   * Visual density, derived from `BlockTableInput.compact` —
   * `false → 'comfortable'`, `true → 'condensed'`.
   */
  density: 'comfortable' | 'condensed';
  /**
   * Resolved row-height ratio, from `BlockTableInput.row_height`. `'1'` uses
   * the density's base row height; `'1.5'` scales both the body-row and
   * header-row heights so cells with a `subtitle` have room for two lines.
   */
  rowHeight: ResolvedTableRowHeight;
  /** Number of grid columns spanned by each displayed table column. */
  columnTracks: number[];
  /**
   * Width in `ch` each displayed text column sizes itself to, aligned to
   * `columnTracks`. `null` for a block column, which sizes to its content.
   */
  columnWidths: Array<number | null>;
  children: {
    /**
     * The column selector, when the table renders it in a trailing header
     * cell rather than the enclosing panel's header. See
     * {@link ElementColumnSelector}.
     */
    columns?: Node;
    header: Node[];
    /** One record per body row, each cell under its `tableCellKey`. */
    rows: Array<Record<string, Node>>;
    detail: Node | null;
    /**
     * Per-row link anchors, one node per body row (aligned to `rows`).
     * Set to an array of row-scoped `@element/link` nodes when the block
     * row trigger has a `link`; `null` otherwise. Each row stretches its
     * anchor to cover the whole row, so the row is a real link. A `peek`
     * trigger sets both `rowLinks` and `onRowClick`.
     */
    rowLinks: Node[] | null;
    /**
     * Pagination control rendered below the body. Set to an
     * `@element/pagination` node when the block was given
     * `overflow.pagination`; `null` otherwise.
     */
    pagination: Node | null;
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
  /**
   * Called when a row is clicked. Activates that row's triggerable.
   * Only present when the row trigger has a `click` {@link Triggerable}.
   * With `children.rowLinks` also present, the row is a peek: only a click
   * without a modifier key activates it.
   */
  onRowClick?: (rowIdx: number) => void;
  /**
   * ARIA `aria-haspopup` value advertised on each clickable row. Only
   * present when `onRowClick` is present.
   */
  rowAriaHasPopup?: TableRowAriaHasPopup;
  /**
   * Index of the row whose triggerable is currently active. Drives
   * `aria-expanded` and the selected-row visual indication on the
   * component. Absent when no row is selected.
   */
  expandedRowIdx?: number;
  /**
   * Interactive column sorting. Present iff the block was given a
   * `sort` slot and sorting is enabled; otherwise headers are inert.
   */
  sort?: ElementTableSort;
  /** Column show/hide/reorder controls. See {@link ElementTableColumns}. */
  columns?: ElementTableColumns;
  /**
   * Number of rows per page in `pagination` mode. The component reserves a
   * stable body height for this many rows, so a short last page keeps a full
   * page's footprint instead of shrinking — no height jump when a
   * content-sized table pages to one with fewer rows. Absent in `scroll` mode.
   */
  reservedRows?: number;
  /**
   * When `true`, the body scrolls vertically and fires the edge listeners.
   * Set iff the block was given `overflow.scroll`.
   */
  scrollable?: boolean;
  /**
   * When `true`, the scrollable body is clipped to a bounded height. Set iff
   * `scrollable` and the block's `content_height` is `fixed`. Without it the
   * body sizes to every row, and the surface around the table scrolls.
   */
  boundedHeight?: boolean;
  /**
   * Fired when the scrollable body reaches the top edge
   * (`scrollTop === 0`). Set iff `scrollable`.
   */
  onScrollTop?: () => void;
  /**
   * Fired when the scrollable body reaches the bottom edge
   * (`scrollTop === scrollHeight - clientHeight`). Set iff
   * `scrollable`.
   */
  onScrollBottom?: () => void;
  /**
   * Per-cell filter targets, row-major and indexed by column position
   * (`cellFilters[rowIdx][colIdx]`, the same `colIdx` as
   * `tableCellKey`). A non-`null` entry marks a filterable cell;
   * it drives the cell's hover quick menu (filter to / exclude this value, copy
   * value). Absent when no column in the table is filterable.
   */
  cellFilters?: Array<Array<CellFilterTarget | null>>;
  /**
   * Applies a cell's pre-resolved filter (or exclude) action — the reducer has
   * already decided its scope: a frame action pushes a frame-wide filter into
   * the surrounding FilterContext (affects every panel); a table action filters
   * THIS table locally (a grouped table's aggregate aliases). Present whenever
   * `cellFilters` is.
   */
  onApplyCellFilter?: (action: CellFilterAction) => void;
  /** Starts or cancels filter metadata when a cell menu opens or closes. */
  onFilterMenuOpenChange?: (open: boolean) => void;
  /** Cell actions must wait for their table scope. */
  filtersPending?: boolean;
  /**
   * The table-local filters currently applied to the table's own output, as
   * removable chips shown above the body. Absent when the table has none.
   */
  tableLocalFilters?: TableLocalFilterChip[];
  /** Remove the table-local filter at `index` (aligned to `tableLocalFilters`). */
  onRemoveTableLocalFilter?: (index: number) => void;
  /**
   * Per-cell background tone, row-major and indexed by column position
   * (`cellBackgrounds[rowIdx][colIdx]`, the same `colIdx` as `tableCellKey`).
   * A non-`undefined` entry tints the whole cell with the container surface
   * for that tone. Absent when no column in the table declares `background_color`.
   */
  cellBackgrounds?: Array<Array<BackgroundColor | undefined>>;
}

export type ElementTable = {
  '@element/table': ElementTableInput;
};

/** Sort direction a column can be ordered by. */
export type TableSortDirection = 'ASC' | 'DESC';

/** Resolved row-height ratio the element takes — `'auto'` has been decided. */
export type ResolvedTableRowHeight = Exclude<TableRowHeight, 'auto'>;

/**
 * `aria-haspopup` value the table advertises on each clickable row,
 * derived from the `click` triggerable's kind. Only present when
 * `click` was supplied.
 */
export type TableRowAriaHasPopup = TriggerableAriaHasPopup;

/**
 * A cell's filter target — present for a filterable body cell. Carries the raw
 * (pre-format) value for "Copy value", plus the two pre-resolved actions the
 * quick menu applies. `null` for cells that aren't filterable (columns without
 * a usable `column` target, or unfilterable types).
 */
export interface CellFilterTarget {
  /** The predicate column, used to identify the cell across metadata updates. */
  column: string;
  value: unknown;
  /** Applied by "Filter to this value". */
  filter: CellFilterAction;
  /** Applied by "Exclude this value". */
  exclude: CellFilterAction;
}

/**
 * A cell's pre-resolved filter action. Applying it toggles — an inactive action
 * adds its predicate, an active one takes it back off — so `active` is also what
 * the menu labels itself from ("Filter to this value" vs "Remove filter").
 */
export type CellFilterAction = CellFilterIntent & {
  /** The predicate is currently applied. */
  active: boolean;
};

/** A table-local filter, shown as a removable chip above the table body. */
interface TableLocalFilterChip {
  label: string;
}

/**
 * Which predicate a cell action carries, and where it lands. `frame` routes a
 * field predicate into the surrounding FilterContext (frame-wide); `table` adds
 * a predicate to the table's own output (table-local). The reducer picks the
 * variant per cell.
 */
export type CellFilterIntent = { frame: ScopedFieldFilterRequest } | { table: TableLocalFilter };
