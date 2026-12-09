import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Spacing } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Element output for `@element/page`.
 *
 * - `padding` — resolved outer padding token (reducer defaults to `md`).
 * - `title` — resolved title string; omitted when absent or empty.
 * - `children` — the page body block.
 */
type ElementPageInput = {
  padding: Spacing;
  title?: string;
  children: Block;
};

export type ElementPage = {
  '@element/page': ElementPageInput;
};
