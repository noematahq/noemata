import { BehaviorSubject, map } from 'rxjs';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import { Row } from '@noemata/table/row.ts';
import type { Format } from '@noemata/format/format.ts';
import {
  triggerableAriaHasPopup,
  triggerableArm,
} from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { resolveAs } from '@noemata/frames-schema/blocks/nodes/blocks/with_as.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import {
  WATERFALL_PRIMARY_OUTPUT,
  type BlockWaterfallInput,
  type WaterfallOutput,
} from '@noemata/frames-schema/blocks/nodes/blocks/waterfall/waterfall_schema.ts';
import { triggerableDetail } from '../use_triggerable_detail.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { declaredChannelFormat } from '../declared_channel_format.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import {
  useResolvedFields,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { useSharedChannelColorScale } from '../hierarchy/use_hierarchy_color_scale.ts';
import { useAsContext } from '../use_as_context.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { buildWaterfallEvents } from './waterfall_events.ts';
import type {
  ElementWaterfall,
  WaterfallEvent,
  WaterfallRowAriaHasPopup,
} from './waterfall_element.ts';

/** The channels naming columns of the resolved table — resolved before the rows are read. */
const WATERFALL_CHANNEL_KEYS = [
  'x1',
  'x2',
  'y',
  'label',
  'subtitle',
  'color',
  'parent_id',
] as const;

/** {@link BlockWaterfallInput} once its channels are the column names they resolve to. */
type ResolvedWaterfallChannels = ResolvedFields<
  BlockWaterfallInput,
  (typeof WATERFALL_CHANNEL_KEYS)[number],
  QueryValueExpressionText
>;

/** Reducer for `@block/waterfall`. */
export default createVizPanelReducer<BlockWaterfallInput, ElementWaterfall>((input) => {
  const {
    from,
    x1,
    x2,
    y,
    label,
    subtitle,
    color,
    parent_id,
    scales,
    click,
    as: asDecl,
    empty,
  } = useResolvedFields<ResolvedWaterfallChannels, BlockWaterfallInput>(
    input,
    WATERFALL_CHANNEL_KEYS,
  );

  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(from), compilationContext);
  }, [from]);

  const data$ = useMemo(() => {
    return table$.pipe(
      map((table) => ({
        ...buildWaterfallEvents(table, {
          x1,
          x2,
          y,
          label,
          subtitle,
          color,
          parentId: parent_id,
        }),
        table,
      })),
      abortableShareReplay(),
    );
  }, [table$, x1, x2, y, label, subtitle, color, parent_id]);

  const data = useAsyncValue(useObservable(data$));

  // The colour channel resolves against the frame-shared assignment, so a
  // `share` key pools a waterfall's services with the charts beside it.
  const colorValues$ = useMemo(() => data$.pipe(map(({ colorValues }) => colorValues)), [data$]);
  const colorScale = useSharedChannelColorScale(scales?.color, colorValues$);

  /**
   * `open$` / `selectedSpan$` mirror the table row-click wiring: the drawer
   * reads `open$` for visibility and writes `false` on close; the `Row`
   * snapshot pins a bounded 1-row projection, so the detail surface keeps
   * showing the span the user picked while the waterfall refreshes.
   */
  const open$ = useMemo(() => new BehaviorSubject<boolean>(false), []);
  const activation$ = useMemo(() => new BehaviorSubject<number>(0), []);
  const selectedSpan$ = useMemo(
    () => new BehaviorSubject<{ row: Row; id: string } | null>(null),
    [],
  );

  useEffect(() => {
    const sub = open$.subscribe((isOpen) => {
      if (!isOpen && selectedSpan$.value !== null) {
        selectedSpan$.next(null);
      }
    });
    return () => sub.unsubscribe();
  }, [open$, selectedSpan$]);

  useEffect(() => {
    if (!click && open$.value) {
      open$.next(false);
    }
  }, [click, open$]);

  const [selectedSpan, emptyMessage, colorFormat] = useAsyncValue([
    useObservable(selectedSpan$),
    useObservable(useVizEmptyMessage$(empty)),
    useExpressionValue<Format>(scales?.color?.format),
  ]);

  // `selected` output: the clicked span as a single-row `Table`, so a
  // descendant can bind it by field (`@expr/get`) or consume it whole
  // (`@block/kv from: "selected"`) with no re-query.
  const selected$ = useMemo(
    () => selectedSpan$.pipe(map((s) => (s ? s.row.table : null))),
    [selectedSpan$],
  );

  const onSpanClick = useMemo(
    () =>
      click
        ? (event: WaterfallEvent) => {
            // Synthetic rows (a repetition-group summary, the orphan parent)
            // have no source row, so they stay inert.
            const index = data.rowIndexById.get(event.id);
            if (index === undefined) {
              return;
            }
            activation$.next(activation$.value + 1);
            selectedSpan$.next({
              row: new Row(data.table.slice(index, index + 1), 0),
              id: event.id,
            });
            open$.next(true);
          }
        : undefined,
    [click, data, open$, selectedSpan$, activation$],
  );
  const activation = useAsyncValue(useObservable(activation$)) ?? 0;

  const arm = useMemo(() => (click ? triggerableArm(click) : undefined), [click]);

  const rowAriaHasPopup: WaterfallRowAriaHasPopup | undefined = useMemo(
    () => (arm ? triggerableAriaHasPopup(arm) : undefined),
    [arm],
  );

  const openExpr = useMemo(() => expr('@expr/raw', open$), [open$]);

  const detail = useMemo((): Node | null => {
    if (!arm || selectedSpan === null) {
      return null;
    }
    return triggerableDetail(arm, selectedSpan.row.toObject(), openExpr, activation);
  }, [arm, selectedSpan, openExpr, activation]);

  const emptyElement = vizEmptyElement(
    empty,
    emptyMessage,
    'No events to display',
    data.events.length === 0,
  );

  // A colour-encoded measure has no axis to carry its format, so an unauthored
  // scale takes the one the column declares — numeric ramps only.
  const colorChannel = useMemo(() => {
    if (color === undefined) {
      return undefined;
    }
    const format =
      colorFormat ??
      (data.colorKind === 'numeric' ? declaredChannelFormat(data.table, color) : undefined);
    return {
      kind: data.colorKind,
      ...(colorScale !== undefined && { scale: colorScale }),
      ...(format !== undefined && { format }),
    };
  }, [color, data.colorKind, data.table, colorScale, colorFormat]);

  const element = useMemo(
    (): ElementWaterfall => ({
      '@element/waterfall': {
        events: data.events,
        ...(onSpanClick !== undefined && {
          onHeaderClick: onSpanClick,
          onBarClick: onSpanClick,
        }),
        ...(rowAriaHasPopup !== undefined && { rowAriaHasPopup }),
        ...(selectedSpan !== null && { expandedId: selectedSpan.id }),
        ...(colorChannel !== undefined && { colorChannel }),
        children: { detail, ...(emptyElement !== null && { empty: emptyElement }) },
      },
    }),
    [
      data.events,
      onSpanClick,
      rowAriaHasPopup,
      selectedSpan,
      colorChannel,
      detail,
      emptyMessage,
      emptyElement,
    ],
  );

  const asMapping = useMemo(
    () => (asDecl ? resolveAs(asDecl, WATERFALL_PRIMARY_OUTPUT) : null),
    [asDecl],
  );
  const sources = useMemo(
    (): Record<WaterfallOutput, typeof selected$> => ({ selected: selected$ }),
    [selected$],
  );
  const asContext = useAsContext(asMapping, sources);

  if (asContext) {
    return { element, context: asContext };
  }
  return element;
});
