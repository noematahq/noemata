import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import { type StackDirection } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import type {
  AlignItems,
  BackgroundColor,
  Height,
  HorizontalSpacing,
  JustifyContent,
  Spacing,
  TextColor,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

type ElementStackInput = {
  direction: StackDirection;
  alignItems?: AlignItems;
  justifyContent?: JustifyContent;
  gap?: HorizontalSpacing;
  padding?: Spacing;
  width?: Width;
  height?: Height;
  /** Text color of the children. Present when `color` is authored. */
  color?: TextColor;
  /** Surface tint. Present when `background_color` is authored. */
  backgroundColor?: BackgroundColor;
  /** Draw a rule between adjacent rendered children. See {@link RowLayoutProps.divider}. */
  divider?: boolean;
  /** Present when the stack shares grid columns with its children. */
  tracked?: true;
  /**
   * Resolved child nodes. Like `@element/layers`, the stack accepts any
   * `Node` so reducers can hand it pre-built elements (not just blocks).
   */
  children: Node[];
};

export type ElementStack = {
  '@element/stack': ElementStackInput;
};
