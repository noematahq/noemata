import { combineLatest, map, of, type Observable } from 'rxjs';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import { vizEmptyElement } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import type {
  ElementGraph,
  GraphEdge,
  GraphNode,
} from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import {
  normalizeGraphNodeGroup,
  type BlockGraphInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import { isBackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { toElementGraphLayout } from '@noemata/frames/shared/blocks/nodes/blocks/graph/graph_element.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { createVizPanelReducer } from '../panel/build_panel.ts';
import {
  applyRebuilt,
  collectKeys,
  useResolvedExpressions,
  type ResolvedFields,
} from '../../../runtime/hooks/use_resolved_expressions.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { toDataTableExpression } from '../../expressions/data_table/data_table_compiler.ts';
import { NO_ROW_LINK, useRowInteractionById } from '../use_row_interaction.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';

const NO_NODE_ROWS$: Observable<Map<string, Record<string, unknown>> | null> = of(null);

/** Edge channels naming columns of the edge table. */
const GRAPH_EDGE_KEYS = ['source', 'target', 'color', 'weight'] as const;

/** Vertex channels naming columns in `nodes.from`. */
const GRAPH_NODE_KEYS = ['id', 'icon', 'color'] as const;

/** The `nodes` slot after its column expressions resolve to column names. */
type ResolvedGraphNodes = ResolvedFields<
  NonNullable<BlockGraphInput['nodes']>,
  (typeof GRAPH_NODE_KEYS)[number] | 'group',
  QueryValueExpressionText
>;

/** {@link BlockGraphInput} once every channel — edge and vertex — is resolved. */
type ResolvedGraphInput = Omit<
  ResolvedFields<BlockGraphInput, (typeof GRAPH_EDGE_KEYS)[number], QueryValueExpressionText>,
  'nodes'
> & { nodes?: ResolvedGraphNodes };

/** Reducer for `@block/graph`. */
export default createVizPanelReducer<BlockGraphInput, ElementGraph>((input) => {
  // Resolve edge and vertex columns separately to leave triggerables unresolved.
  const group = normalizeGraphNodeGroup(input.nodes?.group);
  const groupClick = group.click;
  const props = useResolvedExpressions<ResolvedGraphInput>(
    (collect) => {
      const edges = collectKeys(collect, input, GRAPH_EDGE_KEYS);
      const vertices = input.nodes
        ? collectKeys(collect, input.nodes, GRAPH_NODE_KEYS, 'nodes.')
        : [];
      const groupBy = group.by === undefined ? undefined : collect(group.by, 'nodes.group');
      return (resolved) => {
        const out = applyRebuilt(input, edges, resolved);
        if (input.nodes) {
          const nodes = applyRebuilt(input.nodes, vertices, resolved);
          if (groupBy !== undefined) {
            nodes.group = groupBy(resolved);
          }
          out.nodes = nodes;
        }
        return out as ResolvedGraphInput;
      };
    },
    [input],
  );
  const { from, source, target, color, weight, nodes, layout, empty } = props;
  const click = nodes?.click;
  const nodeIcon = nodes?.icon;
  const nodeColor = nodes?.color;
  const nodeGroup = nodes?.group;

  const table$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(from), compilationContext);
  }, [from]);

  // Vertex-metadata rows keyed by the `nodes.id` column. `null` (no `nodes`
  // slot) keeps the edge-only path on a stable stream.
  const nodeRows$ = useMemo(() => {
    if (!nodes) {
      return NO_NODE_ROWS$;
    }
    const { from: nodesFrom, id } = nodes;
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile<Table>(toDataTableExpression(nodesFrom), compilationContext).pipe(
      map((table) => {
        const rows = new Map<string, Record<string, unknown>>();
        for (const row of table.toRecords()) {
          rows.set(String(row[id]), row);
        }
        return rows;
      }),
      abortableShareReplay(),
    );
  }, [nodes?.from, nodes?.id]);

  const data$ = useMemo(() => {
    return combineLatest([table$, nodeRows$]).pipe(
      map(([table, nodeRows]) => {
        const rows = table.toRecords();
        const edges: GraphEdge[] = [];
        const graphNodes = new Map<string, GraphNode>();
        // Stores the first encountered vertex row for each group label.
        const groupRows = new Map<string, Record<string, unknown>>();

        const addNode = (id: string) => {
          if (graphNodes.has(id)) {
            return;
          }
          const row = nodeRows?.get(id);
          const clickable = click !== undefined && row !== undefined;
          // An absent or empty name leaves the vertex on its default glyph,
          // so a column that only covers some vertices still renders.
          const iconType = nodeIcon ? String(row?.[nodeIcon] ?? '') : '';
          const tone = nodeColor ? row?.[nodeColor] : undefined;
          const group = nodeGroup ? String(row?.[nodeGroup] ?? '') : '';
          if (group !== '' && row !== undefined && !groupRows.has(group)) {
            groupRows.set(group, row);
          }
          graphNodes.set(id, {
            title: id,
            ...(clickable && { clickable }),
            ...(iconType !== '' && { iconType }),
            ...(isBackgroundColor(tone) && { color: tone }),
            ...(group !== '' && { group }),
          });
        };

        for (const row of rows) {
          const sourceId = String(row[source]);
          const targetId = String(row[target]);
          const weightValue = weight ? Number(row[weight]) : undefined;

          edges.push({
            from: sourceId,
            to: targetId,
            color: color ? (row[color] as GraphEdge['color']) : undefined,
            ...(weightValue !== undefined &&
              Number.isFinite(weightValue) && {
                weight: weightValue,
              }),
          });

          addNode(sourceId);
          addNode(targetId);
        }

        // Metadata rows without an edge still render as isolated vertices —
        // the nodes table is the authority on what exists.
        if (nodeRows) {
          for (const id of nodeRows.keys()) {
            addNode(id);
          }
        }

        return { edges, nodes: graphNodes, nodeRows, groupRows };
      }),
      abortableShareReplay(),
    );
  }, [table$, nodeRows$, source, target, color, weight, click, nodeIcon, nodeColor, nodeGroup]);

  const [graphData, emptyMessage] = useAsyncValue([
    useObservable(data$),
    useObservable(useVizEmptyMessage$(empty)),
  ]);

  const rowById = useMemo(() => (nodeId: string) => graphData.nodeRows?.get(nodeId), [graphData]);
  // Vertices take `click` only; the graph has no `link` slot.
  const { onActivate, ariaHasPopup, detail } = useRowInteractionById({
    click,
    link: NO_ROW_LINK,
    rowById,
    // The first vertex with a metadata row: an edge endpoint without one has
    // no fields to bind, so it is not clickable.
    sampleId: useMemo(
      () => () => [...graphData.nodes.keys()].find((id) => graphData.nodeRows?.has(id) ?? false),
      [graphData],
    ),
  });

  const groupRowByLabel = useMemo(
    () => (label: string) => graphData.groupRows.get(label),
    [graphData],
  );
  const {
    onActivate: onGroupActivate,
    ariaHasPopup: groupAriaHasPopup,
    detail: groupDetail,
  } = useRowInteractionById({
    click: groupClick,
    link: NO_ROW_LINK,
    rowById: groupRowByLabel,
    sampleId: useMemo(() => () => graphData.groupRows.keys().next().value, [graphData]),
  });

  // A graph draws vertices, so it is empty when there are none — an edge always
  // contributes its two endpoints, and a `nodes` table contributes its rows.
  const emptyElement = vizEmptyElement(empty, emptyMessage, 'No data', graphData.nodes.size === 0);

  return {
    '@element/graph': {
      nodes: graphData.nodes,
      edges: graphData.edges,
      ...(layout !== undefined && { layout: toElementGraphLayout(layout) }),
      ...(onActivate !== undefined && { onNodeClick: onActivate }),
      ...(ariaHasPopup !== undefined && { nodeAriaHasPopup: ariaHasPopup }),
      ...(onGroupActivate !== undefined && { onGroupClick: onGroupActivate }),
      ...(groupAriaHasPopup !== undefined && { groupAriaHasPopup }),
      children: {
        detail,
        groupDetail,
        ...(emptyElement !== null && { empty: emptyElement }),
      },
    },
  };
});
