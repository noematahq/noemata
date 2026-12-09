import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { type Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

interface ElementMdInput {
  /** The full Markdown source — prose and ```block fences alike. */
  text: string;
  /** Base text size, always resolved (the reducer defaults it). */
  size: Size;
  /**
   * Whether top-level ```block and ```sql fences render as cells. When `false`,
   * the fences render as code blocks and no cell children are produced.
   */
  cells: boolean;
  /**
   * The reduced block for each top-level ```block fence, in document order (the
   * Nth fence ↔ `children[N]`). Absent when the document embeds no blocks. The
   * app renders prose via TipTap and slots each child into its fence's node view.
   */
  children?: Block[];
}

export type ElementMd = {
  '@element/md': ElementMdInput;
};
