import { DIMMED_EDGE_OPACITY, DIMMED_NODE_OPACITY, VERTEX_CLASS } from './graph_constants.ts';

/** A double-quoted CSS string, for use as an attribute selector value. */
function cssString(value: string): string {
  return `"${value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ')}"`;
}

function idList(ids: Iterable<string>): string {
  return [...ids].map((id) => `[data-id=${cssString(id)}]`).join(', ');
}

/**
 * CSS that dims every vertex and edge under `.scope` except `litNodeIds` and
 * `litEdgeIds`, matched on the `data-id` attribute ReactFlow puts on their
 * wrappers. Only vertices carry {@link VERTEX_CLASS}, so group boxes remain
 * undimmed. The stylesheet changes opacity without rerendering nodes or edges
 * when a vertex is hovered.
 */
export function dimmingCss(
  scope: string,
  litNodeIds: ReadonlySet<string>,
  litEdgeIds: readonly string[],
): string {
  const nodes = `.${scope} .react-flow__node.${VERTEX_CLASS}:not(${idList(litNodeIds)}){opacity:${DIMMED_NODE_OPACITY}}`;
  const edges =
    litEdgeIds.length === 0
      ? `.${scope} .react-flow__edge{opacity:${DIMMED_EDGE_OPACITY}}`
      : `.${scope} .react-flow__edge:not(${idList(litEdgeIds)}){opacity:${DIMMED_EDGE_OPACITY}}`;
  return nodes + edges;
}
