import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Rows, Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** Input for the internal `@element/grid_item` wrapper element. */
type ElementGridItemInput = {
  x?: number;
  y?: number;
  cols?: number;
  rows?: number;
  /** Whether this item's span follows the container steps. See `BlockGridProps.collapse`. */
  collapse: boolean;
  /** Resolved column count of the enclosing grid. */
  gridCols: number;
  children: Block;
};

export type ElementGridItem = {
  '@element/grid_item': ElementGridItemInput;
};

/** Element output for `@element/grid`. */
type ElementGridInput = {
  cols: number;
  /** Whether the column count drops in a narrow container. See `BlockGridProps.collapse`. */
  collapse: boolean;
  gap: Size;
  rowHeight: Rows;
  children: ElementGridItem[];
};

export type ElementGrid = {
  '@element/grid': ElementGridInput;
};
