import type {
  BackgroundColor,
  Size,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

interface ElementProgressInput {
  color: BackgroundColor;
  size: Size;
  /** Progress value as a percentage (0–100). */
  value: number;
  prepend?: string;
  append?: string;
}

export type ElementProgress = {
  '@element/progress': ElementProgressInput;
};
