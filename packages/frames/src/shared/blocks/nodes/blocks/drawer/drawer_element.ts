import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Element output for `@element/drawer`.
 *
 * `children` holds the title, description, and body blocks, or is `null` while
 * the drawer is closed (so their subtrees are never reduced).
 *
 * The trigger is no longer owned by the drawer — activators render
 * their own visible element and embed the drawer as a sibling block.
 */
interface ElementDrawerInput {
  id: string;
  size: Size;
  open: boolean;
  setOpen: StateSetter<boolean>;
  children: {
    title: Block;
    /** Present when `description` is authored and not empty. */
    description?: Block;
    body: Block;
  } | null;
}

export type ElementDrawer = {
  '@element/drawer': ElementDrawerInput;
};
