import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BoxOverflow } from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import type {
  BackgroundColor,
  Columns,
  Height,
  Rows,
  Spacing,
  TextColor,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** The box props an element renders, each present when authored. */
export type ElementBoxProps = {
  width?: Width;
  height?: Height;
  maxWidth?: Columns;
  maxHeight?: Rows;
  padding?: Spacing;
  /** Text color of the content. */
  color?: TextColor;
  /** Surface tint. */
  backgroundColor?: BackgroundColor;
  border?: true;
  overflow?: BoxOverflow;
};

export type ElementBoxInput = ElementBoxProps & {
  padding: Spacing;
  /**
   * ARIA role of the box. Not authored; `@block/banner` sets `note`.
   */
  role?: 'note';
  children: Block;
};

export type ElementBox = {
  '@element/box': ElementBoxInput;
};
