import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';

/**
 * A visualization's empty state, built by the block's own reducer once its
 * result is known to be empty. Reducers emit it as the `empty` child of their
 * element; a viz component renders that child in the box its chart would have
 * filled, and otherwise renders the chart.
 *
 * Its presence *is* the emptiness verdict. Both sides used to decide
 * independently — every reducer computed one to gate the call-to-action, and
 * every component computed the same thing again to pick what to render — so the
 * two had to agree by hand. Now only the reducer decides, and the component asks
 * whether it was handed an empty state.
 */
export interface ElementEmptyInput {
  /**
   * The line shown in place of the chart, already resolved: the block's authored
   * `empty` message when there is one, else the block's own default ("No rows",
   * "No entities", …). Which default belongs to which block is the reducer's to
   * know, so it is applied there rather than in every component.
   */
  message: string;
  children?: {
    /**
     * The authored call-to-action, when `empty` was authored as a block rather
     * than a message. Only ever reduced inside an emitted empty state, so its
     * queries stay unrun while the block has data to show.
     */
    block: Node;
  };
}

export type ElementEmpty = {
  '@element/empty': ElementEmptyInput;
};
