import { defineSlotRecipe } from '@chakra-ui/react';
import { popoverAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Flat, bordered popover surface matching the app's other chrome (cards,
 * inputs): square corners and a hairline border rather than Chakra's rounded,
 * shadow-only default. `overflowY: auto` caps tall content (e.g. the timerange
 * calendar) at the `--available-height` Chakra already computes, so a popover
 * that can't fit below its trigger scrolls internally instead of spilling past
 * the viewport.
 *
 * The empty `size` variants only re-declare the keys so `defaultVariants.size`
 * type-checks; the real per-size padding comes from Chakra's popover recipe via
 * the deep merge in `createSystem`.
 */
export const popoverRecipe = defineSlotRecipe({
  className: 'chakra-popover',
  slots: popoverAnatomy.keys(),
  base: {
    content: {
      borderRadius: 'none',
      // The outline does not change the content dimensions.
      borderWidth: 0,
      outlineWidth: '1px',
      outlineStyle: 'solid',
      outlineColor: 'border',
      outlineOffset: '-1px',
      overflowY: 'auto',
    },
  },
});
