import { map } from 'rxjs';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Format } from '@noemata/format/format.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type { ElementTreemap } from '@noemata/frames/shared/blocks/nodes/blocks/treemap/treemap_element.ts';
import type { BlockTreemapInput } from '@noemata/frames-schema/blocks/nodes/blocks/treemap/treemap_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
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

/** Reducer for `@block/treemap`. */
/** The channels naming columns of the resolved table — resolved before the hierarchy is built. */
const TREEMAP_CHANNEL_KEYS = ['group', 'value', 'color'] as const;

/** {@link BlockTreemapInput} once its channels are the column names they resolve to. */
type ResolvedTreemapChannels = ResolvedFields<
  ResolvedFields<BlockTreemapInput, 'value' | 'color', QueryValueExpressionText>,
  'group',
  QueryValueExpressionText | QueryValueExpressionText[]
>;

export default createVizPanelReducer<BlockTreemapInput, ElementTreemap>((input) => {
  const { from, group, value, color, scales, empty } = useResolvedFields<
    ResolvedTreemapChannels,
    BlockTreemapInput
  >(input, TREEMAP_CHANNEL_KEYS);

  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(from), compilationContext);
  }, [from]);

  const built$ = useMemo(() => {
    return table$.pipe(
      map((table) => ({
        root: buildHierarchy({ rows: table.toRecords(), group, value, color }),
        declared: declaredHierarchyFormats(table, value, color),
      })),
      abortableShareReplay(),
    );
  }, [table$, group, value, color]);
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
    '@element/treemap': {
      root,
      colorScale,
      hasColorColumn,
      ...(emptyElement !== null && { children: { empty: emptyElement } }),
      ...(valueFormat !== undefined && { valueFormat }),
      ...(colorFormat !== undefined && { colorFormat }),
    },
  };
});
