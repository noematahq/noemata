import { TINT } from '../../ui/tint.ts';

/** Styles for a translucent `plain` button, which takes on the fill of the row behind it. */
export const TINTED_BUTTON = {
  bg: TINT.soft,
  color: 'fg',
  _hover: { bg: TINT.medium },
  _active: { bg: TINT.strong },
} as const;
