import { combineLatest, defaultIfEmpty, map, of } from 'rxjs';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { Table } from '@noemata/table/table.ts';
import { columnParamType } from '@noemata/table/column_param_type.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { withConstantColumn } from '@noemata/table/with_constant_column.ts';
import type { PlotAnnotation } from '@noemata/frames-schema/blocks/nodes/blocks/plot/annotation/annotation_schema.ts';
import type { PlotMarkType } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_mark.ts';
import type { BlockPlotInput } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { timeAxisColumnOf, timeContextOf } from '../../../../time/time_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useFieldFilter } from '../../../runtime/use_field_filter.ts';
import { buildRangeFilter, type ValueRange } from '../../../runtime/range_filter.ts';
import { useFilterSlots } from '../../../runtime/use_filter_slots.ts';
import {
  filterableViewColumn,
  useLazyViewTableColumns,
} from '../../../runtime/use_view_filter_columns.ts';
import { useSharedColorRange } from '../../../runtime/use_shared_color_range.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useMemoArray } from '../../../runtime/hooks/use_memo_array.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { stepsToPx } from '../steps.ts';
import { createVizPanelReducer, variantId, variantPanelProps } from '../panel/build_panel.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import type { MarkWithDataTable } from '../plot/mark_with_data_table.ts';
import { useResolvedAnnotations } from './annotation/annotation_resolve.ts';
import { lowerAnnotations, pinAnnotationsToTopRow } from './annotation/annotation_lower.ts';
import { facetRowValues } from './facet_rows.ts';
import { buildAnnotationQuery } from './annotation/annotation_query.ts';
import type { ElementPlot } from './element_plot.ts';
import { assertMarkColumns } from './assert_mark_columns.ts';
import { buildMarkQuery } from './plot_build_query.ts';
import { changesToAnnotation } from './plot_changes.ts';
import { foldValueSeries, SERIES_COLUMN } from './fold_value_series.ts';
import { prepareMarkTable } from './prepare_mark_table.ts';
import { orderMarkTable } from './plot_row_order.ts';
import { lowerPlotMark, type PlotLowered, type PlotLoweredChannels } from './lower_plot_mark.ts';
import { lowerPlotScales, markScaleInfo } from './lower_plot_scales.ts';
import { useResolvedScales } from './use_resolved_scales.ts';
import { useResolvedMarks } from './use_resolved_marks.ts';
import { inferPlotScaleKinds, type PlotMarkScaleInfo } from './plot_infer_scales.ts';
import { PLOT2_MARK_META } from './plot_mark_meta.ts';
import { soleSeriesColumn } from './mark_series_column.ts';
import { plotColorValues } from './plot_color_values.ts';
import { normalizePlotInput } from './plot_normalize_input.ts';

/** A single empty row so a constant-only mark (a fixed threshold) still draws. */
const CONSTANT_TABLE = Table.fromDocuments([{}]);

/**
 * A per-mark lowering that re-runs only when the source's time axis changes.
 * Lowering is a pure function of the authored channels and that axis, so every
 * other emission — new rows under the same window — reuses the lowered marks
 * and leaves the memos keyed on them alone.
 */
function memoizeLowering(
  markType: PlotMarkType,
  channels: PlotLoweredChannels,
): (table: Table) => PlotLowered {
  let memo: { key: string; lowered: PlotLowered } | undefined;
  return (table) => {
    const time = timeContextOf(table);
    // Distinguishes "the source names this axis" from "the source has a window
    // but no axis" (which throws) and "the source has no time semantics".
    const key = time === undefined ? '' : (timeAxisColumnOf(table) ?? '\u0000windowed');
    if (memo === undefined || memo.key !== key) {
      memo = { key, lowered: lowerPlotMark(markType, channels, time) };
    }
    return memo.lowered;
  };
}

/**
 * Reducer for `@block/plot`. Normalizes the input to a flat mark list (merging
 * a `multi`'s shared data block), builds each mark's query with
 * {@link buildMarkQuery} — a view table drives a constructed SELECT, anything
 * else resolves to a table — compiles it, lowers each mark to `@element/plot`
 * marks, and derives the scales.
 */
export default createVizPanelReducer<BlockPlotInput, ElementPlot>(
  (input) => {
    const frameRuntime = useFrameRuntime();
    const viewTables = frameRuntime.frame.view.lowered.relations;

    const {
      marks: authoredMarks,
      scales,
      compact,
      aspectRatio,
      contentWidth,
      empty,
      annotations: authoredAnnotations,
    } = useMemo(() => normalizePlotInput(input), [input]);

    // A series mark's `changes: true` sugar becomes an annotation entry
    // reading from `@expr/query`-over-`@expr/changes`. Fold those in with
    // the authored annotations so both flow through the same resolution
    // and lowering pipeline.
    const allAnnotations = useMemo(() => {
      const synthesized: PlotAnnotation[] = [];
      for (const mark of authoredMarks) {
        const changesAnnotation = changesToAnnotation(mark);
        if (changesAnnotation !== undefined) {
          synthesized.push(changesAnnotation);
        }
      }
      if (synthesized.length === 0) {
        return authoredAnnotations;
      }
      return [...(authoredAnnotations ?? []), ...synthesized];
    }, [authoredMarks, authoredAnnotations]);

    // Channels are SQL text and element bindings, so an expression in one has to
    // become a literal before the query is built. Suspends until it has.
    const marks = useResolvedMarks(authoredMarks);
    // Annotations resolve alongside marks: their `x`/`x1`/`x2`/`at` operands
    // become the query's column names and the ruleY's literal y values, so
    // any embedded expression is substituted before the query builder or the
    // lowering reads them. One `useAsyncValue` covers every annotation across
    // the list — the resolver batches them into a single wait.
    const annotations = useResolvedAnnotations(allAnnotations);

    // One child scope per mark, reset when the mark at that position changes
    // identity — a compiler scope holds per-expression state, so a removed mark
    // must not hand its scope to whichever mark shifts into its index.
    const perMark$ = useMemoArray(
      marks,
      (mark) => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        const isViewTable = (tableName: string) => viewTables.has(tableName);
        const { type, value } = fromExternalVariant(mark);
        const markType = type as PlotMarkType;
        const channels = value as PlotLoweredChannels;
        const dataExpr = buildMarkQuery(mark, { isViewTable, compact });
        const table$ = dataExpr
          ? compile<Table>('mark', dataExpr, compilationContext)
          : of(CONSTANT_TABLE);
        // An omitted domain axis binds the source's own time axis, so lowering
        // needs the table — but its result is memoized on the axis the table
        // names, because the lowered marks are the identity every downstream
        // memo keys on. A source that emits a contextless placeholder ahead
        // of its real result re-lowers exactly once.
        const lower = memoizeLowering(markType, channels);
        return table$.pipe(
          map((table) => {
            // Before the mark's own transforms: folding a value list replaces
            // those columns, so a later check would pass on a column that was
            // never there. A constant-only mark reads no data at all.
            if (dataExpr !== undefined) {
              assertMarkColumns(markType, channels, table);
            }
            const { marks: plotMarks, fold, labelConstant, seriesColor } = lower(table);
            const data = fold
              ? foldValueSeries(table, fold.exprs, fold.labels)
              : labelConstant !== undefined
                ? withConstantColumn(table, SERIES_COLUMN, labelConstant)
                : table;
            const marksWithData = plotMarks.map((plotMark) =>
              prepareMarkTable(data, plotMark, channels.fill),
            );
            // The lowered marks share a type and scales; the first carries the
            // bound columns the scale inference reads.
            const head = marksWithData[0];
            const scaleInfo: PlotMarkScaleInfo = head
              ? markScaleInfo(markType, head.mark, head.table, head.timeAxis)
              : {
                  type: markType,
                  element: PLOT2_MARK_META[markType].element,
                  bound: {},
                  facets: { fx: false, fy: false },
                };
            const seriesColorEntry =
              labelConstant !== undefined && seriesColor !== undefined
                ? ([labelConstant, seriesColor] as const)
                : undefined;
            return { marksWithData, scaleInfo, seriesColorEntry };
          }),
        );
      },
      [viewTables, compact],
    );

    // One data stream per annotation, keyed the same way as `perMark$`: each
    // annotation gets a child compiler scope, so a shifted position never
    // inherits its neighbour's state. A constant-only annotation (no `from`,
    // no column channels) resolves to the single-row `CONSTANT_TABLE` so the
    // lowering renders its literals directly.
    const perAnnotation$ = useMemoArray(
      annotations,
      (annotation) => {
        const compilationContext = useReadableContext();
        const compile = useCompiler();
        const isViewTable = (tableName: string) => viewTables.has(tableName);
        const dataExpr = buildAnnotationQuery(annotation, { isViewTable });
        return dataExpr
          ? compile<Table>('annotation', dataExpr, compilationContext)
          : of(CONSTANT_TABLE);
      },
      [viewTables],
    );

    // `lowerPlotScales` passes format, label, domain, and zero to the element,
    // so expressions must be resolved first. Sharing reads the resolved scale
    // too: `share` is mutually exclusive with an authored `domain`, and only
    // the resolved value says whether one is present.
    const resolvedScales = useResolvedScales(scales);
    // Annotation captions are pinned to the top `fy` row, which an authored
    // domain decides when present.
    const fyDomain = resolvedScales?.fy?.domain;

    const rendered$ = useMemo(() => {
      // Two combineLatests folded into one boundary so the reducer suspends
      // once on data: the primary marks and the annotations either settle
      // together or wait together, and downstream sees one atomic emission.
      const marks$ = combineLatest(perMark$).pipe(
        defaultIfEmpty(
          [] as ReadonlyArray<{
            marksWithData: MarkWithDataTable[];
            scaleInfo: PlotMarkScaleInfo;
            seriesColorEntry: readonly [string, string] | undefined;
          }>,
        ),
      );
      const annotationTables$ = combineLatest(perAnnotation$).pipe(defaultIfEmpty([] as Table[]));
      return combineLatest({ perMark: marks$, annotationTables: annotationTables$ }).pipe(
        map(({ perMark, annotationTables }) => {
          const markEntries = perMark.flatMap((entry) => entry.marksWithData);
          const annotationMarks = lowerAnnotations(annotations, annotationTables);
          // Plot's `fy` domain holds the facet values of every mark, the
          // annotations' own facet channels included.
          const topRow = facetRowValues([...markEntries, ...annotationMarks], fyDomain)[0];
          return {
            marksWithData: [...markEntries, ...pinAnnotationsToTopRow(annotationMarks, topRow)],
            // Annotations piggyback on the primary marks' scales — their rules
            // span the frame and their rects extend to the y-domain, so they
            // contribute nothing to inference.
            scaleInfos: perMark.map((entry) => entry.scaleInfo),
            seriesColors: Object.fromEntries(
              perMark.flatMap((entry) => (entry.seriesColorEntry ? [entry.seriesColorEntry] : [])),
            ),
          };
        }),
        abortableShareReplay(),
      );
    }, [perMark$, perAnnotation$, annotations, fyDomain]);

    const rendered = useAsyncValue(useObservable(rendered$)) ?? {
      marksWithData: [] as MarkWithDataTable[],
      scaleInfos: [] as PlotMarkScaleInfo[],
      seriesColors: {} as Record<string, string>,
    };

    const colorValues$ = useMemo(
      () => rendered$.pipe(map((entry) => plotColorValues(entry.marksWithData))),
      [rendered$],
    );
    // Only a categorical colour encoding takes part: a continuous ramp has no
    // categories to agree on, and contributing its numbers would shift every
    // sibling's ranks. `lowerPlotScales` enforces the same rule when applying,
    // so this gate is about what a chart *publishes*.
    const colorKind = useMemo(
      () => inferPlotScaleKinds(rendered.scaleInfos).color,
      [rendered.scaleInfos],
    );
    const sharedColors = useSharedColorRange(
      colorKind === 'categorical' ? resolvedScales?.color : undefined,
      colorValues$,
    );

    const scaleOptions = useMemo(
      () => lowerPlotScales(rendered.scaleInfos, resolvedScales, sharedColors),
      [rendered.scaleInfos, resolvedScales, sharedColors],
    );

    // Ordered against the resolved colour scale, so a stack's layers read the
    // way its legend does — which is only knowable once `lowerPlotScales` has
    // settled the domain (authored, palette-derived, or frame-shared).
    const marksWithData = useMemo(
      () =>
        rendered.marksWithData.map(({ mark, table }) => ({
          mark,
          table: orderMarkTable(table, mark, scaleOptions.color?.domain),
        })),
      [rendered.marksWithData, scaleOptions],
    );

    // Authored empty state — same "no rows in any mark" signal the component
    // detects, computed here so the CTA block only mounts when it will show.
    // Gated on `!compact`: a sparkline renders blank when empty, never the
    // empty state, so the CTA would be invisible.
    const isEmpty = !compact && marksWithData.every((entry) => entry.table.numRows === 0);
    const emptyMessage = useAsyncValue(useObservable(useVizEmptyMessage$(empty)));
    const emptyElement = vizEmptyElement(empty, emptyMessage, 'No data', isEmpty);

    const frameFilter = useFieldFilter();
    const filterSlots = useFilterSlots();

    // A `filter` brush on an axis commits the dragged range as a range
    // predicate on the field that axis declares — the render layer resolves the
    // pixels, the axis's own `format` renders the pill's bounds. The axis is the
    // slot, so each drag supersedes that axis's own filter.
    const onBrushFilter = useMemo(() => {
      if (!filterSlots) {
        return undefined;
      }
      return (axis: 'x' | 'y', range: ValueRange) => {
        const options = scaleOptions[axis];
        if (!options?.brush || !('filter' in options.brush)) {
          return;
        }
        const { field, tables } = options.brush.filter;
        filterSlots.commit(
          axis,
          buildRangeFilter({
            ...range,
            column: field,
            ...(options.format !== undefined && { format: options.format }),
            ...(tables !== undefined && { tables }),
          }),
        );
      };
    }, [filterSlots, scaleOptions]);

    // The single categorical series (fill/stroke) column the legend can turn into
    // a query filter — present only when the marks agree on exactly one series
    // column that is a filterable view column. Ambiguous (>1), synthetic
    // (`__series`), or non-string columns → undefined (the legend keeps only its
    // local isolate/hide there).
    const seriesColumn = useMemo(() => {
      const column = soleSeriesColumn(marksWithData);
      if (column === undefined) {
        return undefined;
      }
      const fieldType = marksWithData
        .flatMap(({ table }) => table.fields())
        .find((field) => field.name === column)?.type;
      return fieldType && columnParamType(fieldType) === 'string'
        ? { column, fieldType }
        : undefined;
    }, [marksWithData]);
    const filterColumns = useLazyViewTableColumns(
      frameFilter !== undefined && seriesColumn !== undefined,
    );
    const seriesFilter =
      seriesColumn === undefined
        ? undefined
        : filterableViewColumn(seriesColumn.column, seriesColumn.fieldType, filterColumns.columns);

    // `compact` (sparkline) and `aspectRatio` (lock x:y so the chart derives its
    // height; 1 = square cells) are whole-plot options — authored on the single
    // mark / `multi` / `calendar` and surfaced by `normalizePlotInput`, not read
    // back off individual marks.
    return {
      '@element/plot': {
        marks: marksWithData,
        ...scaleOptions,
        ...(compact && { compact: true }),
        ...(aspectRatio !== undefined && { aspectRatio }),
        ...(contentWidth !== undefined && { width: stepsToPx(contentWidth) }),
        ...(Object.keys(rendered.seriesColors).length > 0 && {
          seriesColors: rendered.seriesColors,
        }),
        ...(emptyElement !== null && { children: { empty: emptyElement } }),

        ...(seriesFilter !== undefined && { seriesFilter }),
        onFilterMenuOpenChange: filterColumns.onOpenChange,
        filtersPending: filterColumns.pending,
        ...(frameFilter !== undefined && {
          onToggleFilter: frameFilter.toggle,
          activeFilterLabels: frameFilter.activeLabels,
        }),
        ...(onBrushFilter !== undefined && { onBrushFilter }),
      },
    } satisfies ElementPlot;
  },
  { getPanelProps: variantPanelProps, getId: variantId },
);
