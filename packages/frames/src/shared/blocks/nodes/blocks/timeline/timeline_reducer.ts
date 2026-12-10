import { combineLatest, map, of, type Observable } from 'rxjs';
import mapValues from 'lodash-es/mapValues.js';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import { Row } from '@noemata/table/row.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressionOperator } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { resolveAs } from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import {
  joinDefers$,
  normalizeDeferOn,
  type CompiledDefer,
} from '@noemata/frames/shared/blocks/nodes/blocks/defer.ts';
import {
  TIMELINE_PRIMARY_OUTPUT,
  type BlockTimelineInput,
  type BlockTimelineRailProps,
  type BlockTimelineTallProps,
  type TimelineOutput,
  type TimelineSharedProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/timeline/timeline_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { timeContextOf } from '../../../../time/time_context.ts';
import type { ContextKeyLike } from '../../../runtime/context/context_key.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { combineLatestOrEmpty } from '../../../util/combine_latest_or_empty.ts';
import { createVizPanelReducer, variantId, variantPanelProps } from '../panel/build_panel.ts';
import {
  useResolvedFields,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useMemoArray } from '../../../runtime/hooks/use_memo_array.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useTimerange$ } from '../../hooks/use_timerange.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import {
  QueryTaskModeContext,
  type QueryTaskMode,
} from '../../expressions/query/query_task_mode.ts';
import { useAsContext } from '../use_as_context.ts';
import { NO_ROWS, useRowInteraction, useRowTrigger } from '../use_row_interaction.ts';
import { useTriggerableSelection } from '../use_triggerable_detail.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { stepsToPx } from '../steps.ts';
import { buildTimelineChips, buildTimelineLabels } from './timeline_cover.ts';
import {
  buildTimelineItems,
  computeTimelineDomain,
  timelineExtent,
  timelineRowTitle,
  timelineRows,
} from './timeline_items.ts';
import type {
  ElementTimeline,
  TimelineFacet,
  TimelineItem,
  TimelineLabel,
  TimelineLayout,
  TimelineTallConfig,
} from './timeline_element.ts';

/** The channels naming columns of the events table — resolved before the rows are read. */
const TIMELINE_CHANNEL_KEYS = [
  'x1',
  'x2',
  'window',
  'label',
  'severity',
  'detail',
  'transition',
  'before',
  'after',
] as const;

/** {@link TimelineSharedProps} once its channels are the column names they resolve to. */
type ResolvedTimelineChannels = ResolvedFields<
  TimelineSharedProps,
  (typeof TIMELINE_CHANNEL_KEYS)[number],
  QueryValueExpressionText
>;

/** Rail channel expressions that resolve to columns in the events table. */
const TIMELINE_RAIL_CHANNEL_KEYS = ['fy'] as const;

type ResolvedTimelineRailChannels = ResolvedFields<
  BlockTimelineRailProps,
  (typeof TIMELINE_RAIL_CHANNEL_KEYS)[number],
  QueryValueExpressionText
>;

/** The tall variant has no rail channels to resolve. */
const NO_RAIL_CHANNELS: Pick<BlockTimelineRailProps, 'fy'> = {};

/** The single label group of a rail without `fy`: every event. */
const ALL_EVENTS: readonly (string | null)[] = [null];

/** A rail without `labels.pipeline` compiles no labels table. */
const NO_LABEL_GROUPS: readonly (string | null)[] = [];

/**
 * Builds captions from the events table or the labels tables produced by the
 * pipeline. With `fy`, the pipeline runs once per row. Label indices continue
 * across those tables in order. Returns `null` tables when `labels` is absent.
 */
function buildLabels(
  labelsOptions: BlockTimelineRailProps['labels'],
  pipelined: readonly Table[],
  events: Table,
  records: readonly Record<string, unknown>[],
  items: readonly TimelineItem[],
  rows: readonly string[] | null,
): { tables: readonly Table[] | null; labels: TimelineLabel[] | undefined } {
  if (labelsOptions === undefined) {
    return { tables: null, labels: undefined };
  }
  const channels = {
    text: labelsOptions.text,
    x: labelsOptions.x,
    severity: labelsOptions.severity,
    count: labelsOptions.count,
    side: labelsOptions.side,
  };
  if (labelsOptions.pipeline === undefined) {
    return {
      tables: [events],
      labels: buildTimelineLabels(records, records, items, { ...channels, cover: 'self' }),
    };
  }
  const cover = {
    on: labelsOptions.on === undefined ? null : normalizeDeferOn(labelsOptions.on),
    x1: labelsOptions.x1,
    x2: labelsOptions.x2,
  };
  const labels: TimelineLabel[] = [];
  let offset = 0;
  pipelined.forEach((table, group) => {
    const built = buildTimelineLabels(
      table.toRecords(),
      records,
      rows === null ? items : items.filter((item) => item.row === group),
      { ...channels, cover, ...(rows !== null && { row: group }) },
    );
    for (const label of built) {
      labels.push({ ...label, index: offset + label.index });
    }
    offset += table.numRows;
  });
  return { tables: pipelined, labels };
}

/** The row of the labels tables that `index` names, counting through the tables in order. */
function labelRowAt(tables: readonly Table[], index: number): Row {
  let local = index;
  for (const table of tables) {
    if (local < table.numRows) {
      return new Row(table.slice(local, local + 1), 0);
    }
    local -= table.numRows;
  }
  throw new RangeError(`No label row at index ${index}.`);
}

/**
 * A click's snapshot: the clicked event's (or label's) source row pinned as a
 * bounded 1-row projection, so the detail surface keeps showing what the user
 * picked while the timeline refreshes.
 */
interface TimelineSelection {
  row: Row;
  target: { event: number } | { label: number };
}

/**
 * Compile `pipeline` over the events stream. The events table is handed in
 * through `@expr/raw`, so the operators run over the rows already loaded
 * rather than re-running the events query.
 */
function compileOverEvents(
  name: string,
  events$: Observable<Table>,
  pipeline: readonly ExpressionOperator[] | undefined,
): Observable<Table | null> {
  if (pipeline === undefined) {
    return of(null);
  }
  const compile = useCompiler();
  const compilationContext = useReadableContext();
  const head = expr('@expr/raw', events$);
  return compile<Table>(
    name,
    toDataTableExpression({ '@expr/pipeline': [head, ...pipeline] }),
    compilationContext,
  );
}

const selectionRow = (selection: TimelineSelection) => selection.row.toObject();

/** Reduces a timeline block to its element. */
function reduceTimeline(input: BlockTimelineInput) {
  // The block is a tagged union — `{ rail }` or `{ tall }`. The variant is
  // the layout; the props inside carry the shared source/channels plus each
  // variant's own extras.
  const layout: TimelineLayout = 'tall' in input ? 'tall' : 'rail';
  const variant: BlockTimelineRailProps | BlockTimelineTallProps =
    'tall' in input ? input.tall : input.rail;
  const tallOptions: BlockTimelineTallProps | undefined = 'tall' in input ? input.tall : undefined;
  const railOptions: BlockTimelineRailProps | undefined = 'rail' in input ? input.rail : undefined;
  const labelsOptions = railOptions?.labels;
  const chipsOptions = railOptions?.chips;

  const {
    from,
    x1,
    x2,
    window,
    label,
    severity,
    detail,
    transition,
    before,
    after,
    defer,
    event_trigger,
    as: asDecl,
    empty,
  } = useResolvedFields<ResolvedTimelineChannels, TimelineSharedProps>(
    variant,
    TIMELINE_CHANNEL_KEYS,
  );

  const { click, link } = useRowTrigger(event_trigger);
  const { click: labelClick, link: labelLink } = useRowTrigger(labelsOptions?.trigger);

  const appendBlock = tallOptions?.append;
  const resolvedCompact = useAsyncValue(useExpressionValue<boolean>(tallOptions?.compact)) ?? false;
  const rowHeight: TimelineTallConfig['rowHeight'] =
    tallOptions?.row_height === '1' || tallOptions?.row_height === '1.5'
      ? tallOptions.row_height
      : 'auto' === tallOptions?.row_height || tallOptions?.row_height === undefined
        ? resolvedCompact
          ? '1'
          : '1.5'
        : '1.5';
  const cap = tallOptions?.overflow?.cap?.rows ?? 8;
  const moreClick = tallOptions?.overflow?.cap?.click;
  const tallConfig = useMemo(
    (): TimelineTallConfig | undefined =>
      layout === 'tall' ? { compact: resolvedCompact, rowHeight, cap } : undefined,
    [layout, resolvedCompact, rowHeight, cap],
  );

  const events$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>('events', toDataTableExpression(from), compilationContext);
  }, [from]);

  // `fy` rows. The rows are read from the events before the labels compile,
  // because the labels pipeline runs once per row over that row's events.
  const { fy } = useResolvedFields<
    ResolvedTimelineRailChannels,
    Pick<BlockTimelineRailProps, 'fy'>
  >(railOptions ?? NO_RAIL_CHANNELS, TIMELINE_RAIL_CHANNEL_KEYS);
  const facetOptions = railOptions?.scales?.fy;
  // Without an authored domain the rows are the distinct `fy` readings, so
  // only that case waits for the events here.
  const readsRows = fy !== undefined && facetOptions?.domain === undefined;
  const rowsSource$ = useMemo(
    (): Observable<Table | null> => (readsRows ? events$ : of(null)),
    [readsRows, events$],
  );
  const [rowsSource, fyDomain] = useAsyncValue([
    useObservable(rowsSource$),
    useExpressionValue<(string | number)[]>(facetOptions?.domain),
  ]);
  const rowTitles = useMemo(
    () =>
      fy === undefined ? null : timelineRows(rowsSource?.toRecords() ?? NO_ROWS, fy, fyDomain),
    [rowsSource, fy, fyDomain],
  );
  // Keyed on the titles so the rows keep one identity while they are unchanged.
  const rowsKey = rowTitles === null ? null : JSON.stringify(rowTitles);
  const rows = useMemo(() => rowTitles, [rowsKey]);

  const labelsPipeline = labelsOptions?.pipeline;
  const labelGroups = labelsPipeline === undefined ? NO_LABEL_GROUPS : (rows ?? ALL_EVENTS);
  const labelsTableList = useMemoArray(
    labelGroups,
    (row) =>
      compileOverEvents(
        row === null ? 'labels' : `labels:${row}`,
        row === null || fy === undefined
          ? events$
          : events$.pipe(
              map((table) => table.filter((event) => timelineRowTitle(event[fy]) === row)),
            ),
        labelsPipeline,
      ),
    [events$, labelsPipeline, fy],
  );
  const labelsTables$ = useMemo(() => combineLatestOrEmpty(labelsTableList), [labelsTableList]);
  const chipsPipeline = chipsOptions?.pipeline;
  const chipsTable$ = useMemo(
    () => compileOverEvents('chips', events$, chipsPipeline),
    [events$, chipsPipeline],
  );

  // Deferred column sets: mirror `@block/table`'s `defer` — each entry
  // compiles under a scope that marks its query `'deferred'`, so in-flight
  // work holds a non-blocking zone task. The events render immediately;
  // the join lands as each entry arrives.
  const deferList = useMemo(() => Object.entries(defer ?? {}), [defer]);
  const deferEntries: CompiledDefer[] = useMemoArray(
    deferList,
    ([name, entry]) => {
      const compile = useCompiler();
      const overlay = new Map<ContextKeyLike, Observable<unknown>>([
        [QueryTaskModeContext, of('deferred' satisfies QueryTaskMode)],
      ]);
      return {
        name,
        on: normalizeDeferOn(entry.on),
        table$: compile<Table>(`defer:${name}`, toDataTableExpression(entry.from), overlay),
        rows: null,
      };
    },
    [],
  );

  // Joined events table: base events left-joined with every landed defer
  // entry. Entries are seeded `null` so the first emission renders the bare
  // events; each landing re-emits with its columns merged in and its
  // `pendingDefers` flag flipped once every entry has arrived.
  const joined$ = useMemo(() => joinDefers$(events$, deferEntries), [events$, deferEntries]);

  const data$ = useMemo(() => {
    return combineLatest([joined$, labelsTables$, chipsTable$]).pipe(
      map(([joined, labelsSources, chipsSource]) => {
        const records = joined.table.toRecords();
        const items = buildTimelineItems(records, {
          x1,
          x2,
          window,
          label,
          severity,
          detail,
          transition,
          before,
          after,
          ...(fy !== undefined && rows !== null && { fy: { column: fy, rows } }),
        });
        const { tables: labelsTables, labels } = buildLabels(
          labelsOptions,
          labelsSources.filter((source) => source !== null),
          joined.table,
          records,
          items,
          rows,
        );
        const chips =
          chipsOptions === undefined || chipsSource === null
            ? undefined
            : buildTimelineChips(chipsSource.toRecords(), records, items, {
                label: chipsOptions.label,
                severity: chipsOptions.severity,
                count: chipsOptions.count,
                on: normalizeDeferOn(chipsOptions.on ?? chipsOptions.label),
              });
        return {
          table: joined.table,
          records,
          items,
          labelsTables,
          labels,
          chips,
          pendingDefers: joined.pendingDefers,
        };
      }),
      abortableShareReplay(),
    );
  }, [
    joined$,
    labelsTables$,
    chipsTable$,
    labelsOptions,
    chipsOptions,
    fy,
    rows,
    x1,
    x2,
    window,
    label,
    severity,
    detail,
    transition,
    before,
    after,
  ]);

  const data = useAsyncValue(useObservable(data$));

  // Use the event label as the link's default accessible name.
  const eventLinkLabel = useMemo((): ExpressibleString => ({ '@expr/get': label }), [label]);
  const selection = useRowInteraction<TimelineSelection>({
    click,
    link: {
      target: link,
      rows: data.records,
      defaultLabel: eventLinkLabel,
    },
    rowOf: selectionRow,
    sample: useMemo(
      () => () => {
        const item = data.items[0];
        return item === undefined
          ? null
          : {
              row: new Row(data.table.slice(item.index, item.index + 1), 0),
              target: { event: item.index },
            };
      },
      [data],
    ),
  });
  const { onActivate, ariaHasPopup: itemAriaHasPopup, detail: detailNode } = selection;
  const selectedItem = selection.selected;

  // Caption links resolve against label rows. Captions without a
  // `labels.trigger` open the block trigger's `click`.
  const labelLinkRows = useMemo(
    () =>
      labelLink === undefined || data.labelsTables === null
        ? NO_ROWS
        : data.labelsTables.flatMap((table) => table.toRecords()),
    [labelLink, data.labelsTables],
  );
  const labelLinkLabel = useMemo(
    (): ExpressibleString => ({ '@expr/get': labelsOptions?.text ?? label }),
    [labelsOptions, label],
  );
  const labelSelection = useRowInteraction<TimelineSelection>({
    click: labelClick,
    link: {
      target: labelLink,
      rows: labelLinkRows,
      defaultLabel: labelLinkLabel,
    },
    rowOf: selectionRow,
    sample: useMemo(
      () => () => {
        const caption = data.labels?.[0];
        return caption === undefined || data.labelsTables === null
          ? null
          : { row: labelRowAt(data.labelsTables, caption.index), target: { label: caption.index } };
      },
      [data],
    ),
  });
  const labelsHaveTrigger = labelClick !== undefined || labelLink !== undefined;
  const onLabelActivate = labelsHaveTrigger ? labelSelection.onActivate : onActivate;
  const labelAriaHasPopup = labelsHaveTrigger ? labelSelection.ariaHasPopup : itemAriaHasPopup;
  const labelDetailNode = labelSelection.detail;

  // The cap triggerable has no event row bound; it describes the overflow.
  const moreSelection = useTriggerableSelection<{ row: Record<string, unknown> }>(
    moreClick,
    (s) => s.row,
    // The cap control is shown when the events overflow the cap; a headless
    // render opens it in the same state.
    useMemo(() => () => (data.items.length > cap ? { row: {} } : null), [data, cap]),
    'notify',
  );
  const onMoreClick = useMemo(
    () =>
      moreSelection.onActivate === undefined
        ? undefined
        : () => moreSelection.onActivate?.({ row: {} }),
    [moreSelection.onActivate],
  );
  const moreAriaHasPopup = moreSelection.ariaHasPopup;
  const moreDetailNode = moreSelection.detail;

  const [emptyMessage, ambientTimerange] = useAsyncValue([
    useObservable(useVizEmptyMessage$(empty)),
    useObservable(useTimerange$()),
  ]);

  // The domain: the window the events table's rows cover when the query layer
  // stamped one (`effective`, so a shift- or expand-transformed query renders
  // its own rows rather than an empty strip), the ambient timerange otherwise,
  // and the padded data extent last.
  const domain = useMemo(() => {
    const tableWindow = timeContextOf(data.table)?.effective;
    if (tableWindow !== undefined) {
      return { start: tableWindow.start, end: tableWindow.end };
    }
    if (ambientTimerange !== undefined) {
      return { start: ambientTimerange.start, end: ambientTimerange.end };
    }
    return computeTimelineDomain(timelineExtent(data.items));
  }, [data, ambientTimerange]);

  // `selected` output: the clicked event as a single-row `Table`, so a
  // descendant can bind it by field (`@expr/get`) or consume it whole
  // (`@block/kv from: "selected"`) with no re-query.
  const selected$ = useMemo(
    () => selection.selected$.pipe(map((s) => (s === null ? null : s.row.table))),
    [selection.selected$],
  );

  const onItemClick = useMemo(
    () =>
      onActivate === undefined
        ? undefined
        : (item: TimelineItem) => {
            onActivate({
              row: new Row(data.table.slice(item.index, item.index + 1), 0),
              target: { event: item.index },
            });
          },
    [onActivate, data],
  );

  const labelsTables = data.labelsTables;
  const onLabelClick = useMemo(
    () =>
      onLabelActivate === undefined || labelsTables === null
        ? undefined
        : (clicked: TimelineLabel) => {
            onLabelActivate({
              row: labelRowAt(labelsTables, clicked.index),
              target: { label: clicked.index },
            });
          },
    [onLabelActivate, labelsTables],
  );
  const selectedTarget = labelSelection.selected?.target ?? selectedItem?.target;

  // Resolve one link anchor for each event and caption.
  const itemLinks = selection.links ?? undefined;
  const labelLinks = labelsTables === null ? undefined : (labelSelection.links ?? undefined);

  const emptyElement = vizEmptyElement(
    empty,
    emptyMessage,
    'No events to display',
    data.items.length === 0,
  );

  // Per-row append blocks — one `@block/context` per event, wrapping the
  // authored `append` with each column of the joined row bound as an
  // `@expr/literal`. While defers are in flight the block's references may
  // resolve to columns that haven't landed yet, so the appends stay empty
  // (the feed reserves the width via `pendingDefers`) until every join has
  // completed. The runtime reduces each entry in place.
  const appends: Array<Node | null> | undefined = useMemo(() => {
    if (layout !== 'tall' || appendBlock === undefined || data.pendingDefers) {
      return undefined;
    }
    return data.records.map((row): Node | null => {
      const wrapped: Block = {
        '@block/context': {
          extend: mapValues(row as Record<string, unknown>, (value) => asExpression(value)),
          block: appendBlock,
        },
      } as Block;
      return wrapped;
    });
  }, [layout, appendBlock, data.records, data.pendingDefers]);

  const facet = useMemo(
    (): TimelineFacet | undefined =>
      rows === null
        ? undefined
        : {
            rows,
            axis: facetOptions?.axis !== false,
            ...(facetOptions?.row_height !== undefined && {
              rowHeight: stepsToPx(facetOptions.row_height),
            }),
          },
    [rows, facetOptions],
  );

  const element = useMemo(
    (): ElementTimeline => ({
      '@element/timeline': {
        layout,
        items: data.items,
        domain,
        ...(data.labels !== undefined && { labels: data.labels }),
        ...(data.chips !== undefined && { chips: data.chips }),
        ...(facet !== undefined && { fy: facet }),
        ...(data.pendingDefers && { pendingDefers: true }),
        ...(tallConfig !== undefined && { tall: tallConfig }),
        ...(onItemClick !== undefined && { onItemClick }),
        ...(itemAriaHasPopup !== undefined && { itemAriaHasPopup }),
        ...(onLabelClick !== undefined && { onLabelClick }),
        ...(onLabelClick !== undefined && labelAriaHasPopup !== undefined && { labelAriaHasPopup }),
        ...(selectedTarget !== undefined &&
          'event' in selectedTarget && { selectedIndex: selectedTarget.event }),
        ...(selectedTarget !== undefined &&
          'label' in selectedTarget && { selectedLabelIndex: selectedTarget.label }),
        ...(onMoreClick !== undefined && { onMoreClick }),
        ...(moreAriaHasPopup !== undefined && { moreAriaHasPopup }),
        children: {
          detail: detailNode,
          ...(labelDetailNode !== null && { labelDetail: labelDetailNode }),
          ...(itemLinks !== undefined && { itemLinks }),
          ...(labelLinks !== undefined && { labelLinks }),
          ...(emptyElement !== null && { empty: emptyElement }),
          ...(appends !== undefined && { appends }),
          ...(moreDetailNode !== null && { more: moreDetailNode }),
        },
      },
    }),
    [
      layout,
      data.items,
      data.labels,
      data.chips,
      data.pendingDefers,
      facet,
      domain,
      tallConfig,
      appends,
      onItemClick,
      onLabelClick,
      itemAriaHasPopup,
      labelAriaHasPopup,
      selectedTarget,
      detailNode,
      labelDetailNode,
      itemLinks,
      labelLinks,
      emptyElement,
      onMoreClick,
      moreAriaHasPopup,
      moreDetailNode,
    ],
  );

  const asMapping = useMemo(
    () => (asDecl ? resolveAs(asDecl, TIMELINE_PRIMARY_OUTPUT) : null),
    [asDecl],
  );
  const sources = useMemo(
    (): Record<TimelineOutput, typeof selected$> => ({ selected: selected$ }),
    [selected$],
  );
  const asContext = useAsContext(asMapping, sources);

  if (asContext) {
    return { element, context: asContext };
  }
  return element;
}

/** Reduces a timeline block and reads its panel props from the selected variant. */
export default createVizPanelReducer<BlockTimelineInput, ElementTimeline>(reduceTimeline, {
  getPanelProps: variantPanelProps,
  getId: variantId,
});
