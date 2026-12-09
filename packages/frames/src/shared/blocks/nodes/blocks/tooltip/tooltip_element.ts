import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Element output for `@element/tooltip`.
 *
 * - `content` — the resolved text; omitted while it is unresolved or when it
 *   resolves to an empty string, and the element then renders no tooltip
 * - `size` — resolved info-icon size (defaulted to `md`), on the text size scale
 * - `children` — the child block that triggers the tooltip; omitted for the
 *   childless form, which renders an info icon as the trigger
 */
interface ElementTooltipInput {
  content?: string;
  size: Size;
  children?: Block;
}

export type ElementTooltip = {
  '@element/tooltip': ElementTooltipInput;
};
