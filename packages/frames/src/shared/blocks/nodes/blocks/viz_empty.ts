import { isBlock } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import type { ElementEmpty } from './viz_empty_element.ts';

/** Discriminates the block arm of {@link VizEmpty} from the message arm. */
export function isVizEmptyBlock(empty: VizEmpty): empty is Block {
  return isBlock(empty);
}

/**
 * The empty state to hand the element, or `null` while the block has data.
 *
 * This is the single emptiness verdict. A component asks whether it was given
 * one rather than deciding again from the data it received — the two used to be
 * computed independently on either side of the boundary, from expressions that
 * happened to match.
 *
 * A plain function, not a hook: the verdict is only available once the
 * reducer's batch resolves, past the point where a hook could still run in a
 * stable order.
 *
 * @param message the resolved authored message, from {@link useVizEmptyMessage$}
 * @param fallback the block's own default line, used when nothing was authored
 *   or the author supplied a block instead
 */
export function vizEmptyElement(
  empty: VizEmpty | undefined,
  message: string | undefined,
  fallback: string,
  isEmpty: boolean,
): ElementEmpty | null {
  if (!isEmpty) {
    return null;
  }
  const block = empty !== undefined && isVizEmptyBlock(empty) ? empty : undefined;
  return {
    '@element/empty': {
      message: message ?? fallback,
      ...(block !== undefined && { children: { block } }),
    },
  };
}
