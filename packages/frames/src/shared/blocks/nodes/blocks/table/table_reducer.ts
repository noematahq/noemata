import { BehaviorSubject, type Observable } from 'rxjs';
import { combineLatest, distinctUntilChanged, map, of } from 'rxjs';
import isEqual from 'lodash-es/isEqual.js';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { sameJsonValue } from '@noemata/std/same_json_value.ts';
import { q, type QueryExpressionNode, type QueryParamType } from '@noemata/sql/query_node.ts';
import {
  aliasedSelectItem,
  type QueryOrderByNames,
  type QuerySelectItem,
  type QueryValueExpressionText,
} from '@noemata/sql/structured_query.ts';
import { isExpression, expr } from '@noemata/frames-schema/blocks/expression.ts';
import { columnParamType } from '@noemata/table/column_param_type.ts';
import { Table } from '@noemata/table/table.ts';
import { codecSpecName } from '@noemata/table/value_codec.ts';
import { Row } from '@noemata/table/row.ts';
import type { Format } from '@noemata/format/format.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { normalizeBlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { BlockText } from '@noemata/frames-schema/blocks/nodes/blocks/text/text_schema.ts';
import type { RowLinkTarget } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { normalizeRowLink } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type { ElementText } from '@noemata/frames/shared/blocks/nodes/blocks/text/text_element.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { TaggedQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import { type ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  isBackgroundColor,
  type BackgroundColor,
  type ExpressibleBackgroundColor,
  type ExpressibleTextColor,
  type TextColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { resolveAs } from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';
import {
  normalizeCellColumn,
  type DisplayedCellColumn,
  type TableColumn,
  type TableColumnValue,
} from '@noemata/frames-schema/blocks/nodes/blocks/cell_column.ts';
import {
  DeferRows,
  joinDefers$,
  normalizeDeferOn,
  type CompiledDefer,
} from '@noemata/frames/shared/blocks/nodes/blocks/defer.ts';
import { TABLE_PRIMARY_OUTPUT } from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import type {
  ElementColumnSelector,
  ElementTableColumns,
  CellFilterAction,
  CellFilterIntent,
  CellFilterTarget,
  ElementTable,
  ElementTableSort,
  ResolvedTableRowHeight,
  TableSortDirection,
} from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import type {
  BlockTableInput,
  TableOverflow,
  TableSortOptions,
} from '@noemata/frames-schema/blocks/nodes/blocks/table/table_schema.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import {
  PROJECTION_SHAPE,
  SHAPE_VALUE,
  unboundQueryShape,
} from '../../expressions/query/wrap_shapes.ts';
import { StructuredUnboundQueryNode } from '../../expressions/query/authored_structured_query_node.ts';
import { useQueryNode } from '../../expressions/query/use_query.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { combineLatestOrEmpty } from '../../../util/combine_latest_or_empty.ts';
import { fieldFilterLabel, useFieldFilter } from '../../../runtime/use_field_filter.ts';
import { useLazyViewTableColumns } from '../../../runtime/use_view_filter_columns.ts';
import { useResolvedColumnTitles } from '../use_resolved_column_titles.ts';
import { tablesCarrying } from '../../../../db/view_table_columns.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import type { ContextKeyLike } from '../../../runtime/context/context_key.ts';
import { fromForQuerySlot, type QuerySlotFrom } from '../../expressions/data_table/from_source.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import {
  QueryTaskModeContext,
  type QueryTaskMode,
} from '../../expressions/query/query_task_mode.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useContext } from '../../../runtime/hooks/use_context.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { useBranchScope } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useMemoArray } from '../../../runtime/hooks/use_memo_array.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import {
  type RowScope,
  type RowScopes,
  useRowScopes,
} from '../../../runtime/hooks/use_row_scopes.ts';
import { useExpression$ } from '../../../runtime/hooks/use_expression.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { NO_ORDER_BY$, usePagedQuery } from '../pagination/use_paged_query.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { blockTrackCount } from '../block_tracks.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { NO_ROWS, useRowInteraction, useRowTrigger } from '../use_row_interaction.ts';
import type { ElementSkeleton } from '../skeleton/skeleton_schema.ts';
import { useBindableSubject$ } from '../../../runtime/hooks/use_bindable_state.ts';
import { useAsContext } from '../use_as_context.ts';
import { resolveColumnPresentation } from '../column_presentation.ts';
import {
  displayedColumnPositions,
  projectionAliases,
  tableColumnSubtitleName,
  tableColumnKeys,
  tableColumnPresentationKey,
  tableColumnProjections,
  tableColumnValueName,
} from './table_column.ts';
import { tableCellKey } from './table_cell_key.ts';
import {
  buildFieldPredicate,
  combineTableLocalPredicates,
  type TableLocalFilter,
} from './table_local_filter.ts';

const ROW_BG_ALIAS = '__row_bg';

/**
 * Coerce a cell value produced by the row-level `background_color` SQL into a
 * known {@link BackgroundColor} tone. Rows whose value does not name a tone
 * render no tint; each unrecognised value warns once for the life of the
 * process, so an authoring typo surfaces without flooding the console.
 */
function toBackgroundColor(value: unknown, seenUnknown: Set<string>): BackgroundColor | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const text = typeof value === 'string' ? value : String(value);
  if (isBackgroundColor(text)) {
    return text;
  }
  if (!seenUnknown.has(text)) {
    seenUnknown.add(text);
    // eslint-disable-next-line no-console
    console.warn(
      `@block/table: row background_color resolved to "${text}", not a known BackgroundColor — leaving the row untinted.`,
    );
  }
  return undefined;
}

/**
 * How a displayed column's cells become filterable, resolved from its authored
 * `column` and the value's type. The predicate is `<column> = value`, routed
 * frame-wide when `frame` is set, else table-local. `readsRowValue` marks a
 * config whose injected value is the row's value for `column` (a redirect to
 * another output column, or a block/template cell with no scalar of its own)
 * rather than the displayed cell value.
 */
interface ColumnFilterConfig {
  column: string;
  title: string;
  type: QueryParamType;
  /**
   * View tables the predicate may fold into. Empty means it must not go
   * frame-wide at all — the block applies it to its own output instead.
   */
  frame: string[];
  readsRowValue: boolean;
}

/**
 * Resolve a displayed column's filter target into a {@link ColumnFilterConfig},
 * or `null` when the column isn't filterable. An explicit `column` resolves as:
 *
 * - an output column with a safe equality binding — filter on it, injecting
 *   that column's own row value;
 * - an output column with no safe binding (temporal/decimal/composite) — not
 *   filterable (never misread as a redirect);
 * - outside the output (a view column behind a table-local aggregate alias) —
 *   filter targets it with the displayed cell value standing in, which only a
 *   value column has.
 *
 * Without `column`, only string-typed value columns are filterable, on their
 * own value. `hasFrameFilter`/`viewTablesFor` decide whether the predicate
 * routes frame-wide, and to which tables.
 */
function resolveColumnFilterConfig(
  col: DisplayedCellColumn,
  sourceNames: ReadonlySet<string>,
  authoredTitle: string | undefined,
  targetLabel: (name: string) => string,
  paramType: (name: string) => QueryParamType | undefined,
  isOutputColumn: (name: string) => boolean,
  hasFrameFilter: boolean,
  viewTablesFor: (name: string) => string[],
): ColumnFilterConfig | null {
  const { column } = col;
  const displayedColumn = 'value' in col ? tableColumnValueName(col, sourceNames) : undefined;
  // The pill names the column the predicate targets, which is not always the
  // one the cell displays — the header's own title would then label a filter on
  // something else.
  const config = (
    target: string,
    type: QueryParamType,
    readsRowValue: boolean,
  ): ColumnFilterConfig => ({
    column: target,
    title: authoredTitle ?? targetLabel(target),
    type,
    frame: hasFrameFilter ? viewTablesFor(target) : [],
    readsRowValue,
  });

  if (column !== undefined) {
    if (isOutputColumn(column)) {
      const columnType = paramType(column);
      if (!columnType) {
        return null;
      }
      // Self-naming (`column` equal to the displayed value) injects the cell
      // value directly — no row materialization needed.
      return config(column, columnType, displayedColumn !== column);
    }
    if (displayedColumn !== undefined) {
      const cellType = paramType(displayedColumn);
      return cellType ? config(column, cellType, false) : null;
    }
    return null;
  }

  if (displayedColumn !== undefined) {
    return paramType(displayedColumn) === 'string'
      ? config(displayedColumn, 'string', false)
      : null;
  }
  return null;
}

/**
 * Build a cell's pre-resolved filter/exclude actions from its column config,
 * each stamped with whether it is currently applied (`isActive`) so the menu can
 * offer to remove it instead of adding it again.
 */
function buildCellFilterTarget(
  config: ColumnFilterConfig,
  cellValue: unknown,
  row: Record<string, unknown>,
  isActive: (action: CellFilterIntent) => boolean,
): CellFilterTarget {
  const decorate = (intent: CellFilterIntent): CellFilterAction => ({
    ...intent,
    active: isActive(intent),
  });
  const value = config.readsRowValue ? row[config.column] : cellValue;
  const intent = (operator: 'eq' | 'neq'): CellFilterIntent =>
    config.frame.length > 0
      ? {
          frame: {
            column: config.column,
            value,
            operator,
            type: config.type,
            tables: config.frame,
          },
        }
      : {
          table: buildFieldPredicate(config.column, config.title, operator, {
            value,
            type: config.type,
          }),
        };
  return {
    column: config.column,
    value,
    filter: decorate(intent('eq')),
    exclude: decorate(intent('neq')),
  };
}

/**
 * Default overflow when the block omits `overflow`. Hoisted so a bare
 * table doesn't allocate a fresh literal every render.
 */
const DEFAULT_OVERFLOW: TableOverflow = { pagination: {} };

/**
 * Data-layer `order_by` passed to `@expr/unbound_query`: the name-keyed
 * variant, so the sort key is quoted as an output column rather than read as
 * SQL.
 */
type OrderByRecord = QueryOrderByNames;

/** A table with no columns still needs a stream to unwrap. */
const EMPTY_FORMATS$: Observable<(Format | undefined)[]> = of([]);

/** Order-independent string identity for an `order_by`, for change detection. */
function orderByKey(orderBy: OrderByRecord | undefined): string {
  if (!orderBy) {
    return '';
  }
  return Object.keys(orderBy.by)
    .sort()
    .map((column) => `${column}:${orderBy.by[column]}`)
    .join(',');
}

/**
 * Minimum and maximum text column widths, in `ch`. The maximum prevents long
 * values such as command lines and stack traces from widening the table.
 */
const MIN_COLUMN_CH = 6;
const MAX_COLUMN_CH = 48;

/** Fraction of cells whose text length determines the column width. */
const COLUMN_WIDTH_QUANTILE = 0.9;

/**
 * Returns the displayed text for a value cell. Null values and nested tables
 * return an empty string. Numeric formatters receive 64-bit integers as
 * numbers; unformatted integers retain their exact value.
 */
function cellText(value: unknown, formatter: ((value: number) => string) | undefined): string {
  if (value == null || value instanceof Table) {
    return '';
  }
  const isNumeric = typeof value === 'number' || typeof value === 'bigint';
  return String(isNumeric && formatter ? formatter(Number(value)) : value);
}

/**
 * A `@block/text` column title with the column's `description` added, unless
 * the text block sets its own.
 */
function withTextDescription(title: BlockText, description: ExpressibleString | undefined): Block {
  if (description === undefined) {
    return title;
  }
  return { '@block/text': { description, ...normalizeBlockText(title['@block/text']) } };
}

/**
 * Returns the text column width in `ch`, based on the header or the
 * `COLUMN_WIDTH_QUANTILE` quantile of cell value and subtitle lengths.
 * The result stays within the column limits.
 */
function columnWidthCh(title: string, cellLengths: number[]): number {
  const sorted = [...cellLengths].sort((a, b) => a - b);
  const typical = sorted[Math.max(0, Math.ceil(sorted.length * COLUMN_WIDTH_QUANTILE) - 1)] ?? 0;
  return Math.min(MAX_COLUMN_CH, Math.max(MIN_COLUMN_CH, title.length + 2, typical + 1));
}

/** Reducer for `@block/table`. */
export default createVizPanelReducer<BlockTableInput, ElementTable>((input) => {
  const {
    from,
    columns,
    displayed_columns,
    title,
    description,
    aside,
    row_trigger,
    compact,
    sort,
    empty,
    content_height = 'fixed',
    row_height = 'auto',
    as: asDecl,
    defer,
    background_color: rowBackgroundColor,
  } = input;

  // `click` activates a triggerable and `link` makes the whole row an anchor.
  // A `peek` trigger sets both.
  const { click: rowClick, link } = useRowTrigger(row_trigger);

  const resolvedCompact = useAsyncValue(useExpressionValue<boolean>(compact)) ?? false;

  // `'auto'` picks the row-height ratio from the authored columns: `'1.5'`
  // when any value column carries a `subtitle`, else `'1'`. An explicit
  // `'1'` / `'1.5'` on the block overrides that.
  const resolvedRowHeight: ResolvedTableRowHeight =
    row_height !== 'auto'
      ? row_height
      : (columns ?? []).some(
            (col) => typeof col !== 'string' && 'value' in col && col.subtitle !== undefined,
          )
        ? '1.5'
        : '1';

  // Overflow is mandatory — default to pagination so a bare table still
  // bounds its result set. `scroll` with `content_height: 'auto'` renders
  // every row without a height cap, which is the only unbounded mode.
  const overflowVariant = fromExternalVariant(input.overflow ?? DEFAULT_OVERFLOW);
  const overflowKind = overflowVariant.type;
  const paginationOptions =
    overflowVariant.type === 'pagination' ? overflowVariant.value : undefined;

  // Interactive sort state — its own branch so the binding hooks only run when
  // a `sort` slot is present, and are disposed when it goes.
  const sortState = useBranchScope(sort ? 'sort' : 'nosort').run(() =>
    sort ? useSortState(sort) : null,
  );

  // Reactive sort, consumed two ways: the data queries take it as a live
  // `order_by` expression (so a sort never rebuilds the query), and the
  // pagination reset folds it into the session key. `NO_ORDER_BY$` keeps a
  // sort-less table on a stable stream.
  const orderBy$ = sortState?.orderBy$ ?? NO_ORDER_BY$;

  const frameRuntime = useAsyncValue(useContext<FrameRuntime>(FrameRuntimeContext));

  // A row-level `background_color` becomes an aliased select item
  // (`<expr> AS __row_bg`) in `sharedFrom`, so the tone is computed by the
  // database (or the in-memory planner) alongside the row data. The reducer
  // reads `__row_bg` per row and applies it under the cell-level tint. A
  // plain-string expression uses `from` as its immediate source; an
  // `@expr/*`-resolved expression is awaited first via `useExpressionValue`.
  const resolvedRowBackgroundColor = useAsyncValue(
    useExpressionValue<QueryValueExpressionText>(rowBackgroundColor),
  );

  // `wrappedFrom` adapts `from` for the `@expr/unbound_query` `from:` slot
  // (query expressions nest as subqueries; everything else routes through the
  // inline-from external-table overlay). A bare view-table reference becomes
  // a tagged `{ query }` sub-query so the pagination wrapper — which is unbound
  // from the ambient timerange AND filters — still re-applies them.
  const wrappedFrom = useMemo(
    () =>
      fromForQuerySlot(from, {
        isViewTable: (name) => frameRuntime.frame.view.lowered.relations.has(name),
      }),
    [from, frameRuntime],
  );

  // The authored columns of this cycle, set before `from` compiles. A changed
  // `from` reaches its instance with `next` and can emit synchronously, to the
  // projection decision subscribed in an earlier cycle with earlier columns.
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  // The in-memory form of `from`, or `null` for one that composes into SQL and
  // so is never evaluated here. An expression is compiled once, so every query
  // built over it — pagination's identity, count and slice, plus the `all` scan
  // — shares that one evaluation instead of lifting its own copy of the
  // external-table binding. `useCompiler` stays above the branch: the memo's
  // child scope tracks a fixed hook count, and `from` changing shape between
  // renders must not change it.
  const materialized = useMemo((): Expression | null => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return isExpression(wrappedFrom)
      ? expr('@expr/raw', compile(wrappedFrom, compilationContext))
      : null;
  }, [wrappedFrom]);

  // Table-local filters — predicates on the table's OWN output columns, added
  // from a cell menu for columns that aren't frame-view columns (e.g. a grouped
  // table's aggregate aliases). A change re-fetches (a new predicate is a new
  // result set), rather than folding frame-wide.
  const tableLocalFilters$ = useMemo(() => new BehaviorSubject<TableLocalFilter[]>([]), []);
  const tableLocalFilters = useAsyncValue(useObservable(tableLocalFilters$));

  // The live select of the wrap around `from`: `*`, plus — once a result has
  // shown which `value` / `description` expressions the source does not carry
  // as columns — each of those under its alias (see `tableColumnProjections`).
  // The first query runs `from` as authored, and the decision is taken where
  // its result arrives (below), so the query pipeline re-resolves the select
  // the way a sort re-resolves `order_by`: no render cycle carries it. For a
  // client-held `from` that first pass is the in-memory wrap.
  const projectionSelect$ = useMemo(() => new BehaviorSubject<QuerySelectItem[]>(['*']), []);

  // The table-local predicates as one `WHERE` conjunct on every wrap. Over a
  // client-held `from` the in-memory planner evaluates the comparison against
  // the external table, so the wraps stay in process; over a composed `from`
  // the database prunes on it.
  const tableWhere = useMemo(
    (): QueryExpressionNode | undefined => combineTableLocalPredicates(tableLocalFilters),
    [tableLocalFilters],
  );

  // The rows every wrap queries: a sub-query over `from` (materialised once
  // when it is an expression) whose select is the live `projectionSelect$` —
  // `from`'s columns, plus each computed expression and the row tint under
  // its alias. Sort, count, slice and the local `WHERE` then treat an alias
  // like any other output column.
  const sharedFrom = useMemo((): TaggedQuery => {
    const select$ =
      resolvedRowBackgroundColor === undefined
        ? projectionSelect$
        : projectionSelect$.pipe(
            map((select) => [
              ...select,
              aliasedSelectItem(ROW_BG_ALIAS, resolvedRowBackgroundColor),
            ]),
          );
    return tableProjection(materialized ?? wrappedFrom, select$);
  }, [wrappedFrom, materialized, projectionSelect$, resolvedRowBackgroundColor]);

  // Two data-acquisition branches, each in its own keyed scope so hook
  // ordering stays consistent across cycles and the inactive branch
  // disposes cleanly:
  //
  // - `paginated`: wrap with optional `order_by` + `LIMIT/OFFSET` through
  //   `usePagedQuery`, which counts rows only for an in-memory `from`.
  // - `scroll`: wrap with just optional `order_by`, render every row.
  //
  // Both always wrap `from` in `@expr/unbound_query`; the query compiler
  // plans + executes the wrap locally for inline data, so there's no
  // separate in-memory passthrough to special-case.
  const {
    data: pageData,
    data$: visible$,
    paginationElement,
    pageSize,
  } = useBranchScope(paginationOptions ? 'paginated' : 'scroll').run(() => {
    if (paginationOptions) {
      return usePagedQuery({
        from: sharedFrom,
        where: tableWhere,
        projected: materialized !== null,
        sort: { orderBy$, key: orderByKey },
        pageSize: paginationOptions.page_size,
        page: paginationOptions.page,
        compact: resolvedCompact,
        total: materialized !== null,
      });
    }
    const { data, data$ } = useScrollData(sharedFrom, orderBy$, tableWhere, materialized !== null);
    return {
      data,
      data$,
      paginationElement: null as Node | null,
      pageSize: undefined as number | undefined,
    };
  });

  // Deferred column sets. Each entry's `from` compiles under a scope that
  // (a) binds `visible` to the pre-join page — so an entry may bound itself
  // to the displayed rows — and (b) marks its queries `'deferred'`, so
  // in-flight work holds non-blocking zone tasks: the table renders the
  // `from` rows immediately and never re-suspends as entries land. An entry
  // that read `visible` joins only once it emitted after reading the current
  // page, so a new page shows placeholders until the entry lands for it.
  // A frame file read again passes an equal `defer` as a new object; keeping
  // the previous object keeps the entries and their results.
  const authoredDefer = useRef(defer);
  if (!sameJsonValue(authoredDefer.current, defer)) {
    authoredDefer.current = defer;
  }
  const stableDefer = authoredDefer.current;
  const deferList = useMemo(() => Object.entries(stableDefer ?? {}), [stableDefer]);
  const deferEntries: CompiledDefer[] = useMemoArray(
    deferList,
    ([name, entry]) => {
      const compile = useCompiler();
      const rows = new DeferRows(visible$);
      const overlay = new Map<ContextKeyLike, Observable<unknown>>([
        ['visible', rows.visible$],
        [QueryTaskModeContext, of('deferred' satisfies QueryTaskMode)],
      ]);
      return {
        name,
        on: normalizeDeferOn(entry.on),
        table$: compile<Table>(`defer:${name}`, toDataTableExpression(entry.from), overlay),
        rows,
      };
    },
    [visible$],
  );

  // The displayed rows: the page left-joined with every landed defer entry.
  // Entries are seeded `null` (nothing to join yet), so the first emission
  // renders the bare page; each landing re-emits with its columns merged in.
  const joined$ = useMemo(
    () => (deferEntries.length === 0 ? null : joinDefers$(visible$, deferEntries)),
    [visible$, deferEntries],
  );
  const joined = useBranchScope(joined$ ? 'defer' : 'nodefer').run(() =>
    joined$ ? useAsyncValue(useObservable(joined$)) : null,
  );
  const data = joined ? joined.table : pageData;
  const pendingDefers = joined?.pendingDefers ?? false;
  const dataColumnNames = useMemo(() => new Set(data.names), [data]);

  // The source's own columns: a result's names less the aliases the current
  // select added, so the decision reaches a fixed point once the re-query
  // lands. Deferred columns count as source columns, so the decision waits for
  // every defer entry. The subject is read, not subscribed: every change to it
  // is followed by a result, which is what re-renders the block.
  const sourceNamesOf = (table: Table): Set<string> => {
    const aliases = new Set(projectionAliases(projectionSelect$.value));
    return new Set(table.names.filter((name) => !aliases.has(name)));
  };
  const sourceNames = useMemo(() => sourceNamesOf(data), [data, projectionSelect$]);
  // Decide from each result, as it arrives. Its arrival is what runs this, so
  // the emission reaches the query pipeline outside any render cycle; an
  // authoring error (two columns computing different SQL under one alias)
  // errors the select, and so the data the block renders.
  useEffect(() => {
    const results$ = joined$ ?? visible$.pipe(map((table) => ({ table, pendingDefers: false })));
    const subscription = results$.subscribe({
      next: (result) => {
        // A result with no columns at all (an empty inline table) says nothing
        // about the source, so it decides nothing.
        if (result.pendingDefers || result.table.names.length === 0) {
          return;
        }
        try {
          const needed = tableColumnProjections(
            columnsRef.current ?? [],
            sourceNamesOf(result.table),
          );
          const next: QuerySelectItem[] = needed === undefined ? ['*'] : ['*', { as: needed }];
          if (!isEqual(next, projectionSelect$.value)) {
            projectionSelect$.next(next);
          }
        } catch (error) {
          projectionSelect$.error(error);
        }
      },
      // The render subscription reports query failures as block errors. This
      // subscription only updates projections, so it ignores failed results.
      error: () => {},
    });
    return () => subscription.unsubscribe();
  }, [joined$, visible$, columns, projectionSelect$]);

  // Column names produced by `from` alone — the sortable / table-local
  // filterable set when defers are present (sorting and local predicates
  // compose into the `from` query, which doesn't have defer columns).
  const skeletonColumnNames = useMemo(() => new Set(pageData.names), [pageData]);

  // A header and a filter pill's label are plain text, so an expressible title
  // is resolved here — positionally against the authored `columns`. When they
  // are derived from the result instead there is no authored title to resolve.
  const columnTitleGroups = useMemo(() => [columns ?? []], [columns]);
  const [columnTitles] = useResolvedColumnTitles(columnTitleGroups);

  const authoredColumns = useMemo(() => columns?.map(normalizeCellColumn), [columns]);
  const currentColumns = useMemo(
    () => authoredColumns ?? getColumnsFromTable(data).map(normalizeCellColumn),
    [authoredColumns, data],
  );

  // The declared presentation of every name the table displays or filters on:
  // the cell's own column, and the `column` a header sorts and a cell menu
  // targets, which may name a view column the result does not carry.
  const presentation = useMemo(() => {
    const names = currentColumns.flatMap((col) => {
      const key = tableColumnPresentationKey(col, sourceNames);
      return [
        ...(key !== undefined ? [key] : []),
        ...(col.column !== undefined ? [col.column] : []),
      ];
    });
    return resolveColumnPresentation(names, data, frameRuntime);
  }, [currentColumns, sourceNames, data, frameRuntime]);

  // Every authored column, normalized, with `title`/`format` defaults read off
  // the column behind each cell (the one `value` names, else `column`).
  const resolvedColumns: DisplayedCellColumn[] = useMemo(() => {
    return currentColumns.map((col, index): DisplayedCellColumn => {
      const key = tableColumnPresentationKey(col, sourceNames);
      const declared = key !== undefined ? presentation.get(key) : undefined;
      const title = columnTitles?.[index] ?? declared?.label ?? key;
      // The authored `title` is dropped from the spread: it may be an
      // expression, and what goes downstream is the string it resolved to.
      const { title: _authored, ...rest } = col;
      const displayed = { ...rest, ...(title !== undefined && { title }) };
      if ('value' in col) {
        return {
          ...displayed,
          ...(col.format === undefined &&
            declared?.format !== undefined && { format: declared.format }),
        } as DisplayedCellColumn;
      }
      return displayed as DisplayedCellColumn;
    });
  }, [currentColumns, sourceNames, columnTitles, presentation]);

  // Which columns show, in which order. The binding holds column keys; a
  // writable one (the private `@expr/state` default, or an authored
  // `@expr/local_state`) takes the element's hide/show/reorder actions. A
  // read-only list pins the columns and hands the element no controls.
  const columnKeys = useMemo(() => tableColumnKeys(currentColumns), [currentColumns]);
  const [displayedKeys$, setDisplayedKeys] = useBindableSubject$<string[] | undefined>(
    displayed_columns,
  );
  const displayedKeys = useAsyncValue(useObservable(displayedKeys$));
  const displayedPositions = useMemo(
    () => displayedColumnPositions(columnKeys, displayedKeys),
    [columnKeys, displayedKeys],
  );
  // The displayed columns, in display order; everything the element renders
  // per column (headers, cells, sort keys, filters, backgrounds) derives from
  // this list positionally, so hiding and reordering happen here alone.
  const displayedColumns = useMemo(
    () => displayedPositions.map((position) => resolvedColumns[position]),
    [displayedPositions, resolvedColumns],
  );
  const displayedTitles = useMemo(
    () => displayedPositions.map((position) => columnTitles?.[position]),
    [displayedPositions, columnTitles],
  );
  const columnsElement = useMemo((): ElementTableColumns | undefined => {
    if (setDisplayedKeys === undefined) {
      return undefined;
    }
    const available = columnKeys.map((id, position) => ({
      id,
      title: resolvedColumns[position].title ?? id,
    }));
    return {
      displayed: displayedPositions.map((position) => available[position]),
      available,
      onChange: setDisplayedKeys,
    };
  }, [setDisplayedKeys, displayedPositions, columnKeys, resolvedColumns]);
  // The selector goes to the enclosing panel's header when the panel has one
  // (a title, description or aside), and into the table's own header row
  // otherwise — either way it is always present, so the body never shifts.
  const columnSelector = useMemo(
    (): ElementColumnSelector | undefined =>
      columnsElement === undefined ? undefined : { '@element/column_selector': columnsElement },
    [columnsElement],
  );
  const selectorInPanel = title !== undefined || description !== undefined || aside !== undefined;

  const columnTracks = useMemo(
    () => displayedColumns.map((col) => blockTrackCount(extractWithBlock(col)?.type)),
    [displayedColumns],
  );

  const tableHeader = useMemo(
    () =>
      displayedPositions.map((position): Node => {
        const col = resolvedColumns[position];
        const authored = currentColumns[position].title;
        if (typeof authored === 'object' && '@block/text' in authored) {
          return withTextDescription(authored, col.description);
        }
        // The title attribute exposes the full label when the header is clipped.
        const text = col.title ?? '';
        return {
          '@element/text': {
            text,
            ...(text !== '' && { title: text }),
            ...(col.description !== undefined && {
              children: {
                description: { '@block/tooltip': { content: col.description, size: 'sm' } },
              },
            }),
          },
        } satisfies ElementText;
      }),
    [displayedPositions, resolvedColumns, currentColumns],
  );

  const frameFilter = useFieldFilter();
  const filterColumns = useLazyViewTableColumns(frameFilter !== undefined);
  const viewTableColumns = filterColumns.columns;

  // Toggle a predicate on the table's own output, keyed by identity — the same
  // click that added it takes it back off.
  const toggleTableLocalFilter = useMemo(
    () => (filter: TableLocalFilter) => {
      const current = tableLocalFilters$.value;
      const existing = current.find((candidate) => candidate.key === filter.key);
      tableLocalFilters$.next(
        existing ? current.filter((candidate) => candidate !== existing) : [...current, filter],
      );
    },
    [tableLocalFilters$],
  );

  const onRemoveTableLocalFilter = useMemo(
    () => (index: number) => {
      tableLocalFilters$.next(tableLocalFilters$.value.filter((_, i) => i !== index));
    },
    [tableLocalFilters$],
  );

  // Apply a cell's pre-resolved action: a `frame` action toggles a frame-wide
  // filter in the surrounding FilterContext (affects every panel); a `table`
  // action toggles a predicate on THIS table — the correct scope for a grouped
  // table's aggregate aliases (which can't fold frame-wide).
  const onApplyCellFilter = useMemo(
    () => (action: CellFilterAction) => {
      if (filterColumns.pending) {
        return;
      }
      if ('frame' in action) {
        frameFilter?.toggle(action.frame);
      } else {
        toggleTableLocalFilter(action.table);
      }
    },
    [frameFilter, toggleTableLocalFilter, filterColumns.pending],
  );

  // Whether a cell's predicate is already applied — frame-wide by pill label,
  // table-local by predicate identity. Drives the menu's add/remove label.
  const tableLocalKeys = useMemo(
    () => new Set(tableLocalFilters.map((filter) => filter.key)),
    [tableLocalFilters],
  );
  const isCellFilterActive = useMemo(() => {
    const activeLabels = frameFilter?.activeLabels;
    return (intent: CellFilterIntent): boolean =>
      'frame' in intent
        ? (activeLabels?.has(
            fieldFilterLabel(intent.frame.column, intent.frame.operator, intent.frame.value),
          ) ?? false)
        : tableLocalKeys.has(intent.table.key);
  }, [frameFilter, tableLocalKeys]);

  // The single "which columns does the table's own output have, and what do
  // their values bind as" source, shared by filter-config resolution and the
  // sort affordance so both actions test membership the same way.
  // `paramType` is `undefined` for a type with no safe equality binding.
  const { paramType, isOutputColumn } = useMemo(() => {
    const fieldTypes = new Map(data.fields().map((field) => [field.name, field.type]));
    return {
      paramType: (name: string): QueryParamType | undefined => {
        const arrowType = fieldTypes.get(name);
        return arrowType ? columnParamType(arrowType) : undefined;
      },
      isOutputColumn: (name: string): boolean => fieldTypes.has(name),
    };
  }, [data]);

  // Per displayed column: how its cells filter, resolved from the authored
  // `column` and the value's type (`null` for a column without a usable target
  // — see `resolveColumnFilterConfig`).
  const columnFilterConfigs = useMemo((): (ColumnFilterConfig | null)[] => {
    const hasFrameFilter = frameFilter !== undefined;
    return displayedColumns.map((col, index) => {
      const config = resolveColumnFilterConfig(
        col,
        sourceNames,
        displayedTitles[index],
        (name) => presentation.get(name)?.label ?? name,
        paramType,
        isOutputColumn,
        hasFrameFilter,
        (name) => tablesCarrying(viewTableColumns, [name]),
      );
      // A deferred column can't take a table-local predicate — it wraps the
      // `from` query, which doesn't have the column. Frame-wide ones stay.
      // Every config names its predicate's target exactly.
      if (
        config &&
        !filterColumns.pending &&
        deferEntries.length > 0 &&
        config.frame.length === 0 &&
        !skeletonColumnNames.has(config.column)
      ) {
        return null;
      }
      return config;
    });
  }, [
    displayedColumns,
    sourceNames,
    displayedTitles,
    presentation,
    paramType,
    isOutputColumn,
    frameFilter,
    viewTableColumns,
    filterColumns.pending,
    deferEntries,
    skeletonColumnNames,
  ]);

  const tableLocalFilterChips = useMemo(
    () => tableLocalFilters.map((filter) => ({ label: filter.label })),
    [tableLocalFilters],
  );

  const asRows = useMemo(() => data.toRecords(), [data]);

  // The authored per-row parts of each column. Columns derived from the result
  // are plain value columns, which have none.
  const rowParts = useMemo(
    () => authoredColumns?.map(columnRowParts) ?? currentColumns.map(() => NO_ROW_PARTS),
    [authoredColumns, currentColumns.length],
  );

  // The rows of `data` as context bindings, one row scope per row index (rows
  // have no authored key), when a column reads them. A refreshed result with
  // the same rows reaches the per-row expressions below as new binding values,
  // so their instances keep their state.
  const bindsRows = useMemo(() => rowParts.some(readsRow), [rowParts]);
  const rowScopes = useRowScopes(bindsRows ? asRows : NO_ROWS);
  const scopes = rowScopes.scopes;

  // Per-row values of template columns, `null` for other columns. Each
  // template compiles once per row scope.
  const templateValues$ = useMemo(
    (): Observable<(unknown[] | null)[]> =>
      combineLatestOrEmpty(
        rowParts.map(({ template }, colIdx) =>
          template === undefined
            ? NO_ROW_VALUES$
            : rowScopes.combine(scopes.map((row) => row.compile(`template:${colIdx}`, template))),
        ),
      ).pipe(abortableShareReplay()),
    [rowParts, scopes, rowScopes],
  );

  // Per-row cell tones for value columns with a `color` or `background_color`.
  // A literal tone fans out to every row; an expression is resolved per row
  // with the row's fields bound in context (the same mechanism template
  // columns use), so an `@expr/case` over a row field yields conditional
  // formatting. Columns without a tone stay on a constant stream.
  const colorsByColumn$ = useMemo(
    () =>
      tonesByColumn$<TextColor>(
        rowParts.map((parts) => parts.color),
        'color',
        rowScopes,
        scopes,
        asRows.length,
      ),
    [rowParts, rowScopes, scopes, asRows.length],
  );
  const backgroundsByColumn$ = useMemo(
    () =>
      tonesByColumn$<BackgroundColor>(
        rowParts.map((parts) => parts.background),
        'background',
        rowScopes,
        scopes,
        asRows.length,
      ),
    [rowParts, rowScopes, scopes, asRows.length],
  );

  // Per-row cell subtitles for value columns with a `subtitle`, read from the
  // output column it names or is projected under. Columns without a subtitle
  // stay on a constant stream of `undefined`s.
  const subtitlesByColumn$ = useMemo((): Observable<(string | undefined)[][]> => {
    const asColumns = data.toColumns();

    const toStr = (v: unknown): string | undefined =>
      v == null || v === '' ? undefined : String(v);

    return combineLatestOrEmpty(
      resolvedColumns.map((col): Observable<(string | undefined)[]> => {
        if (asRows.length === 0) {
          return of([]);
        }
        const name = 'value' in col ? tableColumnSubtitleName(col, sourceNames) : undefined;
        if (name === undefined) {
          return of(new Array<string | undefined>(asRows.length).fill(undefined));
        }
        const values = asColumns[name] ?? new Array(asRows.length).fill(undefined);
        return of(Array.from(values, toStr));
      }),
    ).pipe(abortableShareReplay());
  }, [resolvedColumns, sourceNames, data, asRows]);

  // Keyed on the formats themselves, not the column objects: `resolvedColumns`
  // rebuilds on every data emission, and a fresh item resets its scope — which
  // would recompile every column's format on each page turn.
  const columnFormatInputs = useMemo(
    () => resolvedColumns.map((col) => ('format' in col ? col.format : undefined)),
    [resolvedColumns],
  );
  // The *streams*, not their current values: `useMemoArray` caches what its
  // callback returned and only re-runs it when the item changes, so an
  // `AsyncValue` snapshot cached here would freeze at whatever the format
  // resolved to first. An observable is stable and keeps emitting.
  const columnFormat$s = useMemoArray(
    columnFormatInputs,
    (format) => useExpression$<Format>(format),
    [],
  );
  const columnFormats$ = useMemo(
    () => (columnFormat$s.length > 0 ? combineLatest(columnFormat$s) : EMPTY_FORMATS$),
    [columnFormat$s],
  );

  // The per-column streams run over every authored column, so hiding or
  // reordering columns neither recompiles a template or colour expression nor
  // re-subscribes; the displayed slice is picked by position below.
  const [templateValues, allColors, allBackgrounds, allSubtitles] = useAsyncValue([
    useObservable(templateValues$),
    useObservable(colorsByColumn$),
    useObservable(backgroundsByColumn$),
    useObservable(subtitlesByColumn$),
  ]);
  // Per column, its value for each row: a value column's values read from
  // `data`, a template column's rendered text, and a block column's rows.
  const allValues = useMemo((): unknown[][] => {
    const asColumns = data.toColumns();
    return resolvedColumns.map((col, colIdx): unknown[] => {
      if ('value' in col) {
        const values = asColumns[tableColumnValueName(col, sourceNames)];
        return values === undefined
          ? new Array(asRows.length).fill(undefined)
          : (Array.from(values) as unknown[]);
      }
      return templateValues[colIdx] ?? asRows;
    });
  }, [resolvedColumns, sourceNames, data, asRows, templateValues]);
  const columnFormats = useAsyncValue(useObservable(columnFormats$));

  // Element-wise deps, so the formatters keep their identity while the resolved
  // formats do — `useAsyncValue` returns a fresh array every cycle, which as a
  // dep would rebuild every cell node each time.
  const allFormatters = useMemo(
    () => columnFormats.map((format) => (format !== undefined ? getFormatter(format) : undefined)),
    columnFormats,
  );
  const pickDisplayed = <T>(all: readonly T[]): T[] =>
    displayedPositions.map((position) => all[position]);
  const colValues = pickDisplayed(allValues);
  const colColors = pickDisplayed(allColors);
  const colBackgrounds = pickDisplayed(allBackgrounds);
  const colSubtitles = pickDisplayed(allSubtitles);
  const formatters = useMemo(
    () => pickDisplayed(allFormatters),
    [allFormatters, displayedPositions],
  );

  // Width in `ch` for each displayed text column; block columns use `null` and
  // size to their content.
  // Memo dependencies use source arrays and positions; pickDisplayed creates fresh arrays.
  const columnWidths = useMemo(
    (): Array<number | null> =>
      displayedColumns.map((col, colIdx) => {
        if (!('value' in col || 'template' in col)) {
          return null;
        }
        const lengths = (colValues[colIdx] ?? []).flatMap((value, rowIdx) => [
          cellText(value, formatters[colIdx]).length,
          colSubtitles[colIdx]?.[rowIdx]?.length ?? 0,
        ]);
        return columnWidthCh(col.title ?? '', lengths);
      }),
    [displayedColumns, allValues, displayedPositions, formatters, allSubtitles],
  );

  const tableRows = useMemo((): Array<Record<string, Node>> => {
    const rows = new Array(colValues[0]?.length ?? 0).fill(undefined);
    const valueNames = displayedColumns.map((col) =>
      'value' in col ? tableColumnValueName(col, sourceNames) : undefined,
    );

    return rows.map((_, rowIdx): Record<string, Node> => {
      const cells = displayedColumns.map((col, colIdx): Node => {
        // While a defer entry is in flight, cells whose value can only come
        // from it render a shimmer placeholder: value columns missing from the
        // joined data, and (coarsely) template/block cells — their expressions
        // may reference deferred fields the row lacks so far.
        const displayName = valueNames[colIdx];
        if (pendingDefers && (displayName === undefined || !dataColumnNames.has(displayName))) {
          return { '@element/skeleton': {} } satisfies ElementSkeleton;
        }

        const formatter = formatters[colIdx];
        const colValue = colValues[colIdx][rowIdx];

        if ('value' in col || 'template' in col) {
          const color = colColors[colIdx][rowIdx];
          // A `row_height: '1'` override leaves no room for the subtitle line,
          // so drop it from the emitted cell rather than clipping it.
          const subtitle = resolvedRowHeight === '1' ? undefined : colSubtitles[colIdx]?.[rowIdx];
          // A null/undefined cell (an unmatched `defer` join, a missing
          // column) renders empty — never the literal "null"/"undefined".
          // A sub-table cell (a nested column shown as a plain value)
          // renders empty too — never "[object Object]"; consume it with
          // a block column instead.
          // A 64-bit integer column reads as `bigint`; a format takes its
          // number, and an unformatted cell prints the exact integer.
          const text = cellText(colValue, formatter);
          const width = columnWidths[colIdx];
          return {
            '@element/text': {
              text,
              ...(width !== null && text.length >= width && { title: text }),
              ...(color !== undefined && { color }),
              ...(subtitle !== undefined && { subtitle }),
            },
          };
        }

        const { block } = rowParts[displayedPositions[colIdx]];
        if (block === undefined || !colValue || typeof colValue !== 'object') {
          throw new Error(`Expected object at ${colIdx}/${rowIdx}, got ${typeof colValue}`);
        }

        return { '@block/context': { extend: scopes[rowIdx].extend, block } };
      });
      return Object.fromEntries(cells.map((cell, colIdx) => [tableCellKey(colIdx), cell]));
    });
  }, [
    allValues,
    allColors,
    allSubtitles,
    displayedPositions,
    columnWidths,
    formatters,
    displayedColumns,
    sourceNames,
    pendingDefers,
    dataColumnNames,
    resolvedRowHeight,
    rowParts,
    scopes,
  ]);

  // Records are only needed for the `link` desugar; a `click` snapshots a
  // `Row` straight off `data` instead (see `onRowClick`).
  const rowData = useMemo(() => (link ? asRows : NO_ROWS), [asRows, link]);
  // Per-cell filter targets, row-major and aligned to `tableRows`. Only cells in
  // a filterable column carry a target (its pre-resolved filter/exclude actions
  // over the raw pre-format value); the rest are `null`. Omitted entirely when
  // no column is filterable, so the component adds no hover affordance to a
  // plain table. Row records back a block/template column's `column` value, so
  // they're materialized only when such a column is filterable.
  const cellFilters = useMemo((): (CellFilterTarget | null)[][] | undefined => {
    if (!columnFilterConfigs.some((config) => config !== null)) {
      return undefined;
    }
    const rowCount = colValues[0]?.length ?? 0;
    const needsRows = columnFilterConfigs.some((config) => config?.readsRowValue ?? false);
    const rows = needsRows ? asRows : [];
    return Array.from({ length: rowCount }, (_, rowIdx) =>
      columnFilterConfigs.map((config, colIdx) =>
        config
          ? buildCellFilterTarget(
              config,
              colValues[colIdx][rowIdx],
              rows[rowIdx] ?? {},
              isCellFilterActive,
            )
          : null,
      ),
    );
  }, [columnFilterConfigs, colValues, data, isCellFilterActive]);

  // Per-row background tones from the block-level `background_color`, one
  // entry per row aligned to `tableRows`. `undefined` for rows whose SQL
  // value does not name a `BackgroundColor` tone (the warning is emitted
  // once per unrecognised value in {@link toBackgroundColor}).
  const seenUnknownRowBackgrounds = useMemo(() => new Set<string>(), []);
  const rowBackgrounds = useMemo((): (BackgroundColor | undefined)[] | undefined => {
    if (resolvedRowBackgroundColor === undefined || !data.hasColumn(ROW_BG_ALIAS)) {
      return undefined;
    }
    const values = data.getChild(ROW_BG_ALIAS).toArray();
    return Array.from(values, (value) => toBackgroundColor(value, seenUnknownRowBackgrounds));
  }, [data, resolvedRowBackgroundColor, seenUnknownRowBackgrounds]);

  // Per-cell background tones, row-major and aligned to `tableRows`. A cell
  // falls back to the row-level tint when its column declared no
  // `background_color`; the column value wins otherwise. Omitted entirely
  // when neither source contributes a tone, so a plain table takes no extra
  // `bg` styling.
  const cellBackgrounds = useMemo((): (BackgroundColor | undefined)[][] | undefined => {
    const columnHasBg = colBackgrounds.some((col) => col.some((bg) => bg !== undefined));
    const rowHasBg = rowBackgrounds?.some((bg) => bg !== undefined) ?? false;
    if (!columnHasBg && !rowHasBg) {
      return undefined;
    }
    const rowCount = colBackgrounds[0]?.length ?? rowBackgrounds?.length ?? 0;
    return Array.from({ length: rowCount }, (_, rowIdx) =>
      colBackgrounds.map((col) => col[rowIdx] ?? rowBackgrounds?.[rowIdx]),
    );
  }, [colBackgrounds, rowBackgrounds]);

  const rowLinkLabel = useMemo(
    (): ExpressibleString => (link ? defaultRowLinkLabel(link) : ''),
    [link],
  );

  // The selected row snapshot drives the triggerable, output table, expanded
  // state, and highlight.
  const {
    onActivate: activateRow,
    ariaHasPopup: rowAriaHasPopup,
    detail,
    selected: selectedRow,
    selected$: selectedRow$,
    links: rowLinks,
  } = useRowInteraction<TableRowSelection>({
    click: rowClick,
    link: {
      target: link,
      rows: rowData,
      defaultLabel: rowLinkLabel,
    },
    rowOf: tableSelectionRow,
    sample: useMemo(
      () => () => (data.numRows > 0 ? { row: new Row(data.slice(0, 1), 0), index: 0 } : null),
      [data],
    ),
  });

  const emptyMessage = useAsyncValue(useObservable(useVizEmptyMessage$(empty)));

  // `selected` output: the clicked row as a single-row `Table`, or `null` when
  // nothing is selected. A table (not a bare `Row`) so a descendant can bind it
  // by field with `@expr/get` (`selected.Duration` — `@expr/get` reads the cell
  // of a single-row table) *and* consume it whole, e.g. `@block/kv from:
  // "selected"` renders the clicked row as a record with no re-query. The `Row`
  // snapshot already backs a bounded 1-row table, so this just unwraps it.
  const selected$ = useMemo(
    () => selectedRow$.pipe(map((s) => (s ? s.row.table : null))),
    [selectedRow$],
  );

  const onRowClick = useMemo(
    () =>
      activateRow
        ? (rowIdx: number) => {
            if (rowIdx < 0 || rowIdx >= data.numRows) {
              return;
            }
            // Snapshot a bounded 1-row projection: a `Row` pins its backing
            // table, so slicing keeps the snapshot O(1) instead of retaining
            // the whole page (or, in scroll mode, the full result set) for as
            // long as the drawer — or a `selected` binding — stays alive.
            activateRow({ row: new Row(data.slice(rowIdx, rowIdx + 1), 0), index: rowIdx });
          }
        : undefined,
    [activateRow, data],
  );

  const expandedRowIdx = selectedRow !== null ? selectedRow.index : undefined;

  const resolvedDensity = resolvedCompact ? 'condensed' : 'comfortable';

  // Sort affordance for the element: which header maps to which
  // sortable column id (`null` for template / block columns), plus the
  // active column/direction and the click handler. Present only when a
  // `sort` slot is active.
  const sortElement: ElementTableSort | undefined = useMemo(() => {
    if (!sortState) {
      return undefined;
    }
    // ORDER BY runs on the table's own output, so `column` is the sort key
    // only when it names an output column; otherwise a value column falls
    // back to the output column it displays (the one it names, or its
    // computed alias) and other headers stay inert (see the README's Sorting
    // section). Deferred columns are not sortable either: the sort composes
    // into the `from` query, which runs before the join and doesn't have them.
    const sortableColumns = displayedColumns.map((col) => {
      const id =
        col.column !== undefined && isOutputColumn(col.column)
          ? col.column
          : 'value' in col
            ? tableColumnValueName(col, sourceNames)
            : null;
      if (id === null || (deferEntries.length > 0 && !skeletonColumnNames.has(id))) {
        return null;
      }
      return id;
    });
    return {
      ...(sortState.column !== undefined && { column: sortState.column }),
      ...(sortState.direction !== undefined && { direction: sortState.direction }),
      columns: sortableColumns,
      ...(sortState.onSort !== undefined && { onSort: sortState.onSort }),
    };
  }, [sortState, displayedColumns, sourceNames, isOutputColumn, deferEntries, skeletonColumnNames]);

  // Scroll-mode listeners are stable no-ops for now. When binding
  // outputs land (see the design doc), the reducer will replace
  // these with subject writers — the schema slot stays the same.
  const scrollNoop = useMemo(() => () => {}, []);

  // Authored empty state — same "no rows" signal the component detects,
  // computed here so the CTA block only mounts when it will actually show.
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No rows', tableRows.length === 0);

  const table = useMemo((): ElementTable => {
    return {
      '@element/table': {
        density: resolvedDensity,
        rowHeight: resolvedRowHeight,
        columnTracks,
        columnWidths,
        ...(onRowClick !== undefined && { onRowClick }),
        ...(rowAriaHasPopup !== undefined && { rowAriaHasPopup }),
        ...(expandedRowIdx !== undefined && { expandedRowIdx }),
        ...(sortElement !== undefined && { sort: sortElement }),
        ...(columnsElement !== undefined && { columns: columnsElement }),
        ...(content_height === 'fixed' && pageSize !== undefined && { reservedRows: pageSize }),
        ...(overflowKind === 'scroll' && {
          scrollable: true,
          ...(content_height === 'fixed' && { boundedHeight: true }),
          onScrollTop: scrollNoop,
          onScrollBottom: scrollNoop,
        }),
        ...(cellFilters !== undefined && { cellFilters, onApplyCellFilter }),
        onFilterMenuOpenChange: filterColumns.onOpenChange,
        filtersPending: filterColumns.pending,
        ...(cellBackgrounds !== undefined && { cellBackgrounds }),
        ...(tableLocalFilterChips.length > 0 && {
          tableLocalFilters: tableLocalFilterChips,
          onRemoveTableLocalFilter,
        }),
        children: {
          ...(columnSelector !== undefined && !selectorInPanel && { columns: columnSelector }),
          header: tableHeader,
          rows: tableRows,
          detail,
          rowLinks,
          pagination: paginationElement,
          ...(emptyElement !== null && { empty: emptyElement }),
        },
      },
    };
  }, [
    resolvedDensity,
    resolvedRowHeight,
    columnTracks,
    columnWidths,
    onRowClick,
    rowAriaHasPopup,
    expandedRowIdx,
    sortElement,
    columnsElement,
    columnSelector,
    selectorInPanel,
    emptyMessage,
    emptyElement,
    pageSize,
    content_height,
    overflowKind,
    scrollNoop,
    cellFilters,
    cellBackgrounds,
    onApplyCellFilter,
    filterColumns.onOpenChange,
    filterColumns.pending,
    tableLocalFilterChips,
    onRemoveTableLocalFilter,
    tableHeader,
    tableRows,
    detail,
    rowLinks,
    paginationElement,
  ]);

  // Publish the table's `as` outputs into its subtree. The `all` output is the
  // full unbounded set: reuse `visible$` in scroll mode (identical query) and
  // only compile a separate scan in pagination mode, gated on `as` actually
  // requesting `all` so a table that doesn't never builds it.
  const asMapping = useMemo(
    () => (asDecl ? resolveAs(asDecl, TABLE_PRIMARY_OUTPUT) : null),
    [asDecl],
  );
  const wantsAll = asMapping?.has('all') === true && overflowKind !== 'scroll';
  const scopedAll$ = useBranchScope(wantsAll ? 'all' : 'noall').run(() =>
    wantsAll ? useUnboundedQuery(sharedFrom, orderBy$, tableWhere, materialized !== null) : null,
  );
  const all$ = scopedAll$ ?? visible$;
  // The published `visible` carries the joined rows (what the user sees);
  // `all` stays the bare `from` set — defer entries are not joined into it.
  const displayData$ = useMemo(
    () => (joined$ ? joined$.pipe(map((state) => state.table)) : visible$),
    [joined$, visible$],
  );
  const sources = useMemo(
    () => ({ visible: displayData$, selected: selected$, all: all$ }),
    [displayData$, selected$, all$],
  );
  const asContext = useAsContext(asMapping, sources);

  const actions = selectorInPanel ? columnSelector : undefined;
  if (asContext || actions !== undefined) {
    return {
      element: table,
      ...(asContext && { context: asContext }),
      ...(actions !== undefined && { actions }),
    };
  }
  return table;
});

/** The per-row values of a column that is not a template column: none. */
const NO_ROW_VALUES$ = of(null);

/** The authored parts of a column that are evaluated or rendered once per row. */
interface ColumnRowParts {
  /** A template column's `@expr/handlebars`. */
  template?: Expression;
  /** A value column's `color`: a literal tone, or an expression resolved per row. */
  color?: ExpressibleTextColor;
  /** A value column's `background_color`, read like `color`. */
  background?: ExpressibleBackgroundColor;
  /** The block a block column renders per row. */
  block?: Block;
}

const NO_ROW_PARTS: ColumnRowParts = {};

/** Whether a column with `parts` reads the row's fields. */
function readsRow(parts: ColumnRowParts): boolean {
  return (
    parts.template !== undefined ||
    parts.block !== undefined ||
    isExpression(parts.color) ||
    isExpression(parts.background)
  );
}

function columnRowParts(col: Exclude<TableColumn, string>): ColumnRowParts {
  if ('template' in col) {
    return { template: expr('@expr/handlebars', col.template) };
  }
  if ('value' in col) {
    return { color: col.color, background: col.background_color };
  }
  const block = extractWithBlock(col);
  return { block: { [block.type]: block.value } as Block };
}

/**
 * The per-row tones of each column, from each column's tone. A literal tone
 * (or none) fans out to all `rowCount` rows; an expression compiles once per
 * row scope under `key` and the column index.
 */
function tonesByColumn$<T>(
  tones: readonly (T | Expression | undefined)[],
  key: string,
  rowScopes: RowScopes,
  scopes: readonly RowScope[],
  rowCount: number,
): Observable<(T | undefined)[][]> {
  return combineLatestOrEmpty(
    tones.map((tone, colIdx) =>
      tone === undefined || !isExpression(tone)
        ? of(new Array<T | undefined>(rowCount).fill(tone as T | undefined))
        : rowScopes.combine(
            scopes.map((row) => row.compile<T | undefined>(key + ':' + colIdx, tone)),
          ),
    ),
  ).pipe(abortableShareReplay());
}

function getColumnsFromTable(input: Table): TableColumnValue[] {
  // Nested sub-table columns (the `table` codec) have no value rendering —
  // they exist for block cells to consume — so auto-derived columns skip
  // them rather than showing a column of blanks.
  return input.names
    .filter((name) => {
      const spec = input.columnMeta[name]?.codec;
      return spec === undefined || codecSpecName(spec) !== 'table';
    })
    .map((name) => ({ value: name }));
}

interface TableRowSelection {
  row: Row;
  index: number;
}

const tableSelectionRow = (selection: TableRowSelection) => selection.row.toObject();

/**
 * Accessible name for a row link whose `link` slot omits `label`: the route or
 * frame id of a frame target, the URL, the file path, or the entry ref. An
 * expression target resolves per row (labels are `ExpressibleString`).
 */
function defaultRowLinkLabel(link: RowLinkTarget): ExpressibleString {
  const target = normalizeRowLink(link);
  switch (target.type) {
    case 'route':
      return target.value.route;
    case 'frame_id':
      return target.value.frame_id;
    case 'to':
      return target.value.url;
    case 'file':
      return target.value.path;
    case 'ref':
      return target.value.ref;
  }
}

/**
 * Interactive single-column sort state. `column$` / `direction$` are
 * two-way bindings (defaulting to in-memory `@expr/state`) holding the
 * active column id and direction; both start `undefined` (nothing
 * sorted, no indicator). `onSort` sorts a fresh column `ASC` or flips
 * the active column's direction.
 *
 * Exposes `orderBy$` — a stable stream of the data-layer `order_by` (or
 * `undefined`) — rather than a rendered value: the data queries take it
 * as a live `order_by` expression (so a sort re-resolves the query in
 * place instead of rebuilding it), and the pagination reset folds it
 * into the session key without losing its `scan` memory on a re-cycle.
 *
 * Returns `null` when `enabled` (default `true`) resolves false — the
 * binding hooks still run (stable hook order), but the sort stream and
 * the element affordance are both suppressed.
 */
function useSortState(sort: TableSortOptions): {
  orderBy$: Observable<OrderByRecord | undefined>;
  column: string | undefined;
  direction: TableSortDirection | undefined;
  onSort?: (column: string) => void;
} | null {
  const enabled = useAsyncValue(useExpressionValue<boolean>(sort.enabled)) ?? true;

  const [column$, setColumn] = useBindableSubject$<string | undefined>(sort.column);
  const [direction$, setDirection] = useBindableSubject$<TableSortDirection | undefined>(
    sort.direction,
  );

  const [column, direction] = useAsyncValue([useObservable(column$), useObservable(direction$)]);

  // Headers are clickable only when both bindings are writable; a read-only
  // sort shows a fixed indicator with inert headers.
  const writable = setColumn !== undefined && setDirection !== undefined;

  const onSort = useMemo(
    () =>
      writable
        ? (col: string) => {
            if (col === column && direction !== undefined) {
              setDirection?.(direction === 'ASC' ? 'DESC' : 'ASC');
            } else {
              setColumn?.(col);
              setDirection?.('ASC');
            }
          }
        : undefined,
    [writable, column, direction, setColumn, setDirection],
  );

  const orderBy$ = useMemo(
    () =>
      combineLatest([column$, direction$]).pipe(
        map(([col, dir]): OrderByRecord | undefined =>
          col !== undefined && dir !== undefined ? { by: { [col]: dir } } : undefined,
        ),
        distinctUntilChanged((a, b) => orderByKey(a) === orderByKey(b)),
        abortableShareReplay(),
      ),
    [column$, direction$],
  );

  const sortState = useMemo(
    () => ({ orderBy$, column, direction, onSort }),
    [orderBy$, column, direction, onSort],
  );

  if (!enabled) {
    return null;
  }

  return sortState;
}

/** The shape definition of the unbounded scan over a table's projection. */
export const ROWS_SHAPE = unboundQueryShape(q.cached, {
  from: PROJECTION_SHAPE,
  where: SHAPE_VALUE,
  order_by: SHAPE_VALUE,
});

/** The rows of `relation` with the columns `select$` emits, the `from` of a table's wraps. */
export function tableProjection(
  relation: QuerySlotFrom,
  select$: Observable<QuerySelectItem[]>,
): TaggedQuery {
  return { unbound_query: { from: relation, select: asExpression(select$) } };
}

/** Every row of `sharedFrom` that `tableWhere` keeps, in the order `orderBy$` emits. */
export function rowsQuery(
  sharedFrom: QuerySlotFrom,
  tableWhere: QueryExpressionNode | undefined,
  orderBy$: Observable<OrderByRecord | undefined>,
  projected: boolean,
): StructuredUnboundQueryNode {
  return new StructuredUnboundQueryNode(
    { from: sharedFrom, where: asExpression(tableWhere), order_by: asExpression(orderBy$) },
    projected ? ROWS_SHAPE : null,
  );
}

/**
 * Wrap `from` in a single `@expr/unbound_query` with a live `order_by`
 * expression — no `LIMIT/OFFSET`, no count query — over the entire result set.
 * Because `order_by` is expression-valued, a sort re-resolves the wrap through
 * the existing subscription (rows stay stale until the re-sorted set arrives)
 * rather than rebuilding it. Shared by the scroll overflow path and the `all`
 * output. A `sharedFrom` that is the projection over a relation expression
 * (`projected`) binds the lowerings of {@link ROWS_SHAPE}.
 */
function useUnboundedQuery(
  sharedFrom: QuerySlotFrom,
  orderBy$: Observable<OrderByRecord | undefined>,
  tableWhere: QueryExpressionNode | undefined,
  projected: boolean,
): Observable<Table> {
  return useMemo(() => {
    const compilationContext = useReadableContext();
    return useQueryNode(rowsQuery(sharedFrom, tableWhere, orderBy$, projected), compilationContext);
  }, [sharedFrom, orderBy$, tableWhere, projected]);
}

/**
 * Scroll path: render every row of the unbounded set. For inline data the query
 * compiler plans + executes the wrap locally.
 */
function useScrollData(
  sharedFrom: QuerySlotFrom,
  orderBy$: Observable<OrderByRecord | undefined>,
  tableWhere: QueryExpressionNode | undefined,
  projected: boolean,
): { data: Table; data$: Observable<Table> } {
  const rows$ = useUnboundedQuery(sharedFrom, orderBy$, tableWhere, projected);
  return { data: useAsyncValue(useObservable(rows$)), data$: rows$ };
}
