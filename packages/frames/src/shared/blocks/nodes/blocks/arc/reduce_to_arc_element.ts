import { map } from 'rxjs';
import { fromExternalVariant, type FromExternalVariant } from '@noemata/std/variant.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Format } from '@noemata/format/format.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type { ElementArc } from '@noemata/frames/shared/blocks/nodes/blocks/arc/arc_element.ts';
import type {
  ArcSunburst,
  BlockArcInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/arc/arc_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import {
  useResolvedFields,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { buildHierarchy } from '../hierarchy/build_hierarchy.ts';
import { declaredHierarchyFormats } from '../hierarchy/declared_hierarchy_formats.ts';
import { useHierarchyColorScale } from '../hierarchy/use_hierarchy_color_scale.ts';
import { isHierarchyEmpty } from '../hierarchy/hierarchy_node.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';

/** The variant tags of {@link BlockArcInput} — a new shape is a missing key here. */
type ArcShape = FromExternalVariant<BlockArcInput>['type'];

/** The channels naming columns of the resolved table — resolved before the hierarchy is built. */
const ARC_CHANNEL_KEYS = ['group', 'value', 'color'] as const;

/** {@link ArcSunburst} once its channels are the column names they resolve to. */
type ResolvedArcChannels = ResolvedFields<
  ResolvedFields<ArcSunburst, 'value' | 'color', QueryValueExpressionText>,
  'group',
  QueryValueExpressionText | QueryValueExpressionText[]
>;

/** Default hole per shape, as a fraction of the outer radius. */
const DEFAULT_INNER_RADIUS: Record<ArcShape, number> = { pie: 0, donut: 0.6, sunburst: 0 };

/**
 * Reducer body for `@block/arc`: compile the data source, build a
 * value-weighted {@link buildHierarchy} tree (depth 1 for pie/donut, deeper for
 * sunburst), and emit `@element/arc`. Channels are read off the widest variant
 * ({@link ArcSunburst}, whose `group` covers the single-column shapes).
 */
export function reduceToArcElement(input: BlockArcInput): ElementArc {
  const { type, value } = fromExternalVariant(input);
  // The channels name columns of the resolved table, so an expression in one has
  // to become that name before the hierarchy is built.
  const channels = useResolvedFields<ResolvedArcChannels, ArcSunburst>(
    value as ArcSunburst,
    ARC_CHANNEL_KEYS,
  );
  const { from, group, value: measure, color, scales, empty } = channels;
  const innerRadius = channels.inner_radius ?? DEFAULT_INNER_RADIUS[type];

  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(from), compilationContext);
  }, [from]);

  const built$ = useMemo(() => {
    return table$.pipe(
      map((table) => ({
        root: buildHierarchy({ rows: table.toRecords(), group, value: measure, color }),
        declared: declaredHierarchyFormats(table, measure, color),
      })),
      abortableShareReplay(),
    );
  }, [table$, group, measure, color]);
  const hierarchy$ = useMemo(() => built$.pipe(map((built) => built.root)), [built$]);

  const [built, emptyMessage, authoredValueFormat, authoredColorFormat] = useAsyncValue([
    useObservable(built$),
    useObservable(useVizEmptyMessage$(empty)),
    useExpressionValue<Format>(scales?.value?.format),
    useExpressionValue<Format>(scales?.color?.format),
  ]);
  const { root, declared } = built;
  // Neither channel has an axis to carry its format, so an unauthored scale
  // takes the one its column declares.
  const valueFormat = authoredValueFormat ?? declared.value;
  const colorFormat = authoredColorFormat ?? declared.color;
  const hasColorColumn = color !== undefined;
  const colorScale = useHierarchyColorScale({ scales, hierarchy$, hasColorColumn });
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No data', isHierarchyEmpty(root));

  return {
    '@element/arc': {
      root,
      innerRadius,
      colorScale,
      hasColorColumn,
      ...(emptyElement !== null && { children: { empty: emptyElement } }),
      ...(valueFormat !== undefined && { valueFormat }),
      ...(colorFormat !== undefined && { colorFormat }),
    },
  };
}
