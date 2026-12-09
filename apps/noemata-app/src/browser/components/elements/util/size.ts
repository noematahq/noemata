import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** Logical panel/sheet widths per `Size` token. */
export const SIZE_TO_WIDTH: Record<Size, string> = {
  '2xs': '18rem',
  xs: '20rem',
  sm: '24rem',
  md: '28rem',
  lg: '32rem',
  xl: '40rem',
  '2xl': '48rem',
};
