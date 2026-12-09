import { map } from 'rxjs';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table, TableField } from '@noemata/table/table.ts';
import type { FieldFilterTarget } from '@noemata/frames-schema/blocks/field_filter.ts';
import type { Format } from '@noemata/format/format.ts';
import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { normalizeWaffleFill } from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';
import type { ElementWaffle } from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import type {
  BlockWaffleInput,
  ResolvedWaffleFill,
} from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import {
  useResolvedFields,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { declaredChannelFormat } from '../declared_channel_format.ts';
import { resolveColumnPresentation } from '../column_presentation.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useFieldFilter } from '../../../runtime/use_field_filter.ts';
import {
  filterableViewColumn,
  useViewTableColumns,
} from '../../../runtime/use_view_filter_columns.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { useSharedChannelColorScale } from '../hierarchy/use_hierarchy_color_scale.ts';
import { NO_ROWS, useRowInteractionById, useRowTrigger } from '../use_row_interaction.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { buildWaffle, waffleColorValues, type WaffleData } from './waffle_data.ts';

/** Returns view scalar titles for named columns that declare one. */
function declaredColumnLabels(
  names: readonly string[],
  table: Table,
  frameRuntime: FrameRuntime,
): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  for (const [name, { label }] of resolveColumnPresentation(names, table, frameRuntime)) {
    if (label !== undefined) {
      labels.set(name, label);
    }
  }
  return labels;
}

/**
 * The channels naming columns of the resolved table — resolved before the cells
 * are laid out. `fill` is included for its object form, whose `expression` is a
 * column too.
 */
const WAFFLE_CHANNEL_KEYS = ['entity', 'group', 'label', 'color', 'fill'] as const;

/** {@link BlockWaffleInput} once its channels are the column names they resolve to. */
type ResolvedWaffleChannels = ResolvedFields<
  ResolvedFields<
    BlockWaffleInput,
    'entity' | 'group' | 'label' | 'color',
    QueryValueExpressionText
  >,
  'fill',
  ResolvedWaffleFill
>;

export default createVizPanelReducer<BlockWaffleInput, ElementWaffle>((input) => {
  const {
    from,
    entity,
    group,
    label,
    color,
    fill,
    scales,
    shape,
    cell_gap,
    limit,
    cell_trigger,
    group_trigger,
    empty,
    legend,
  } = useResolvedFields<ResolvedWaffleChannels, BlockWaffleInput>(input, WAFFLE_CHANNEL_KEYS);
  const { click, link } = useRowTrigger(cell_trigger);
  // Without a `group` column every cell sits in the one unnamed section, which
  // has no label to activate.
  const { click: groupClick, link: groupLink } = useRowTrigger(
    group === undefined ? undefined : group_trigger,
  );

  const { column: fillColumn, origin: fillOrigin } = normalizeWaffleFill(fill);

  const resolvedGap = useAsyncValue(useExpressionValue<number>(cell_gap)) ?? 0;
  const resolvedLimit = useAsyncValue(useExpressionValue<number>(limit));
  const resolvedLegend = useAsyncValue(useExpressionValue<boolean>(legend)) ?? true;

  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(from), compilationContext);
  }, [from]);

  const frameRuntime = useFrameRuntime();

  const data$ = useMemo(() => {
    return table$.pipe(
      map(
        (
          table,
        ): {
          data: WaffleData;
          fields: readonly TableField[];
          declaredColorFormat: Format | undefined;
          columnLabels: ReadonlyMap<string, string>;
        } => ({
          data: buildWaffle(table.toRecords(), {
            entity,
            group,
            label,
            color,
            fill: fillColumn,
            limit: resolvedLimit,
          }),
          fields: table.fields(),
          declaredColorFormat: declaredChannelFormat(table, color),
          columnLabels: declaredColumnLabels(
            [color, fillColumn].filter((name) => name !== undefined),
            table,
            frameRuntime,
          ),
        }),
      ),
      abortableShareReplay(),
    );
  }, [table$, entity, group, label, color, fillColumn, resolvedLimit, frameRuntime]);

  const hasColorColumn = color !== undefined;

  const colorValues$ = useMemo(
    () => data$.pipe(map(({ data }) => waffleColorValues(data, hasColorColumn))),
    [data$, hasColorColumn],
  );
  const colorScale = useSharedChannelColorScale(scales?.color, colorValues$);

  const [resolved, emptyMessage, colorFormat] = useAsyncValue([
    useObservable(data$),
    useObservable(useVizEmptyMessage$(empty)),
    useExpressionValue<Format>(scales?.color?.format),
  ]);
  const { data, fields } = resolved;
  // A colour-encoded measure has no axis to carry its format, so an unauthored
  // scale takes the one the column declares — numeric ramps only.
  const resolvedColorFormat =
    colorFormat ?? (data.colorKind === 'numeric' ? resolved.declaredColorFormat : undefined);

  const rowById = useMemo(() => (cellId: string) => data.rowsByCell.get(cellId), [data]);
  // Navigation mode: one resolved anchor per cell, aligned to `cells` by
  // index. The accessible name defaults to the entity's display label — the
  // row context binds the cell's fields, so `@expr/get` resolves per cell.
  const cellLinkRows = useMemo(
    () => (link ? data.cells.map((cell) => data.rowsByCell.get(cell.id) ?? {}) : NO_ROWS),
    [link, data],
  );
  const cellLinkLabel = useMemo(
    (): ExpressibleString => ({ '@expr/get': label ?? entity }),
    [label, entity],
  );
  const {
    onActivate,
    ariaHasPopup,
    detail,
    links: cellLinks,
  } = useRowInteractionById({
    click,
    link: {
      target: link,
      rows: cellLinkRows,
      defaultLabel: cellLinkLabel,
    },
    rowById,
    sampleId: useMemo(() => () => data.cells[0]?.id, [data]),
  });

  const groupRowByName = useMemo(() => (name: string) => data.rowsByGroup.get(name), [data]);
  const groupLinkRows = useMemo(
    () =>
      groupLink
        ? data.groups.map((entry) =>
            entry.name === null ? {} : (data.rowsByGroup.get(entry.name) ?? {}),
          )
        : NO_ROWS,
    [groupLink, data],
  );
  const groupLinkLabel = useMemo((): ExpressibleString => ({ '@expr/get': group ?? '' }), [group]);
  const {
    onActivate: onGroupActivate,
    ariaHasPopup: groupAriaHasPopup,
    detail: groupDetail,
    links: groupLinks,
  } = useRowInteractionById({
    click: groupClick,
    link: {
      target: groupLink,
      rows: groupLinkRows,
      defaultLabel: groupLinkLabel,
      labelSize: 'xs',
    },
    rowById: groupRowByName,
    sampleId: useMemo(() => () => data.rowsByGroup.keys().next().value, [data]),
  });

  const frameFilter = useFieldFilter();
  const viewFilterColumns = useViewTableColumns();

  // The categorical-colour column a legend filter action can target, scoped to
  // the view tables that carry it — the same gate as plot legends.
  const colorFilter = useMemo((): FieldFilterTarget | undefined => {
    if (data.colorKind !== 'categorical' || color === undefined) {
      return undefined;
    }
    const fieldType = fields.find((field) => field.name === color)?.type;
    return filterableViewColumn(color, fieldType, viewFilterColumns);
  }, [color, data.colorKind, fields, viewFilterColumns]);

  const isEmpty = data.totalCount === 0;
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No entities', isEmpty);

  return {
    '@element/waffle': {
      cells: data.cells,
      groups: data.groups,
      shape: shape ?? 'hex',
      gap: resolvedGap,
      fillOrigin,
      ...(colorScale !== undefined && { colorScale }),
      ...(color !== undefined && { colorColumn: color }),
      ...(color !== undefined &&
        resolved.columnLabels.has(color) && { colorLabel: resolved.columnLabels.get(color) }),
      ...(fillColumn !== undefined && { fillColumn }),
      ...(fillColumn !== undefined &&
        resolved.columnLabels.has(fillColumn) && {
          fillLabel: resolved.columnLabels.get(fillColumn),
        }),
      colorKind: data.colorKind,
      ...(resolvedColorFormat !== undefined && { colorFormat: resolvedColorFormat }),
      totalCount: data.totalCount,
      legend: resolvedLegend,
      ...(onActivate !== undefined && { onCellClick: onActivate }),
      ...(ariaHasPopup !== undefined && { cellAriaHasPopup: ariaHasPopup }),
      ...(onGroupActivate !== undefined && { onGroupClick: onGroupActivate }),
      ...(groupAriaHasPopup !== undefined && { groupAriaHasPopup }),
      ...(colorFilter !== undefined && { colorFilter }),
      ...(frameFilter !== undefined && {
        onToggleFilter: frameFilter.toggle,
        activeFilterLabels: frameFilter.activeLabels,
      }),
      children: {
        detail,
        cellLinks,
        groupDetail,
        groupLinks,
        ...(emptyElement !== null && { empty: emptyElement }),
      },
    },
  };
});
