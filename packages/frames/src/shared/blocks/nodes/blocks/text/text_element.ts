import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  FontWeight,
  Size,
  TextColor,
  TextOverflow,
  WhiteSpace,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementBoxProps } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import type { ElementPositionedIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';

/** A resolved span of `@element/text`. Unset fields inherit from the element. */
export interface ElementTextSpan {
  text: string;
  color?: TextColor;
  weight?: FontWeight;
}

/**
 * `@block/text` always sets `width`. `auto` sizes the box to its content;
 * `fill` makes the box fill its parent, as in table and kv cells.
 */
export interface ElementTextInput extends ElementBoxProps {
  /** The resolved text, or the resolved spans to render inline, in order. */
  text: string | ElementTextSpan[];
  size?: Size;
  weight?: FontWeight;
  /** Present when `white_space` is authored. */
  whiteSpace?: WhiteSpace;
  /** Present when `text_overflow` is authored. */
  textOverflow?: TextOverflow;
  /** Present when `icon` is authored. */
  icon?: ElementPositionedIcon;
  /**
   * Optional supplementary text rendered on a second line beneath `text`, in a
   * smaller `xs` size with a muted color. Used by `@block/table` to render a
   * column's per-row `subtitle`; unset means a single-line text.
   */
  subtitle?: string;
  /**
   * Native tooltip text, shown on hover. `@block/table` sets it on a cell whose
   * value may be cut off by its column, so the full value stays readable.
   */
  title?: string;
  children?: {
    /** The `@block/tooltip` info icon carrying the authored `description`, rendered after the text. */
    description?: Block;
  };
}

export type ElementText = {
  '@element/text': ElementTextInput;
};
