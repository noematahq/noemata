import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import { BlockEmptyState } from '../renderer/states/block_empty_state.tsx';

/**
 * A visualization's empty state, emitted by the block's reducer once its result
 * is known to be empty. The message arrives resolved — authored, or the block's
 * own default — and any authored call-to-action arrives as its child.
 *
 * It imposes no height of its own (`minHeight="0"`): the host renders it in the
 * box its chart would have filled (see `BODY_SIZING`), and a stat gives it the
 * tighter footprint of the value rows it replaces. Sizing stays a render-layer
 * concern, which is what keeps it out of the element the reducer builds.
 */
export const EmptyComponent: ComponentElement<ElementEmpty> = ({ message, children }) => {
  return (
    <BlockEmptyState label={message} minHeight="0">
      {children?.block}
    </BlockEmptyState>
  );
};
