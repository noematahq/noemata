import { useRef } from 'react';
import type { Component } from '@noemata/frames/browser/components/component.ts';
import { useComponentRenderContext } from '@noemata/frames/browser/renderer/use_component_render_context.ts';
import type { InspectableComponentProps } from '@noemata/frames/shared/blocks/nodes/blocks/inspectable/inspectable.ts';
import { useIsNodeHighlighted } from '../../../highlight/node_highlight.ts';
import { NodeHighlightBox } from '../../../highlight/node_highlight_box.tsx';
import { InspectBoundary } from './inspect_boundary.tsx';
import { inspectableWrapperStyle } from './inspectable_wrapper_style.ts';
import { useInspectActionHosts } from './use_inspect_action_hosts.ts';
import { useInspectActive } from './use_inspect_active.ts';

/**
 * Renders an `@element/inspectable` boundary around its block. Inspect mode
 * adds a sibling `InspectBoundary` shield without remounting the block. The
 * shield highlights and selects the block and blocks its interactions. Shields
 * share a z-index, so the later shield paints above the earlier one. Placing
 * the shield before the block lets nested boundaries paint above their parent.
 *
 * Independently of inspect mode, the block lights up with a passive
 * {@link NodeHighlightBox} when an external surface (the debug panel on row
 * hover) highlights it.
 *
 * `nodeId` is the engine node id, injected by the renderer's slot;
 * {@link useInspectActionHosts} resolves every action from it at click time —
 * except the screenshot, which captures the wrapper this component refs.
 */
export const InspectableComponent: Component<InspectableComponentProps> = ({
  nodeId,
  fill,
  children,
}) => {
  const wrapper = useRef<HTMLDivElement>(null);
  const active = useInspectActive();
  const { hosts, capture } = useInspectActionHosts(nodeId, wrapper);
  const { engine } = useComponentRenderContext();
  const highlighted = useIsNodeHighlighted(engine.readableNodeId(nodeId));

  return (
    // The renderer records this boundary's settled height by node id and uses
    // it to size the direct child's first-load skeleton on the next load.
    <div
      ref={wrapper}
      style={inspectableWrapperStyle(fill ?? false)}
      data-reserve-id={nodeId}
      data-reserve-self=""
    >
      {active ? <InspectBoundary capture={capture} wrapper={wrapper} hosts={hosts} /> : null}
      {children}
      {highlighted ? <NodeHighlightBox /> : null}
    </div>
  );
};
