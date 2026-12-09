import {
  type IconPosition,
  type IconType,
} from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { Size, TextColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

export interface ElementIconInput {
  iconType: IconType;
  size: Size;
  color: TextColor;
}

/** An icon beside text. Unset `size` and `color` take the values of the text's container. */
export interface ElementPositionedIcon {
  iconType: IconType;
  position: IconPosition;
  size?: Size;
  color?: TextColor;
}

export type ElementIcon = {
  '@element/icon': ElementIconInput;
};
