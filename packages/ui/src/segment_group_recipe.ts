import { defineSlotRecipe } from '@chakra-ui/react';
import { segmentGroupAnatomy } from '@chakra-ui/react/anatomy';
import { CONTROL_HEIGHT } from './control_height.ts';

/**
 * Item height for a size: the control height less the track's `2xs` inset on
 * each side, so the whole group matches a button of the same size.
 */
function itemHeight(size: 'xs' | 'sm' | 'md' | 'lg') {
  return { item: { height: `calc({sizes.${CONTROL_HEIGHT[size]}} - 2 * {spacing.2xs})` } };
}

/**
 * SegmentGroup squared off and flattened to match the rest of the UI (inputs,
 * combobox, menu): no rounded corners on the track, items, or the moving
 * indicator, and no shadows — neither the track's `inset` shadow nor the
 * indicator's raised `sm` shadow. The selected segment reads as a flat filled
 * cell (the indicator's `bg`) against the `bg.muted` track. Hovering a
 * selectable segment tints it to `bg.emphasized` (one step above the track),
 * mirroring the `interactive` layerStyle's fast / ease-out feedback. Everything
 * else (colors, borders, sizing) comes from Chakra's segment-group recipe via
 * the deep merge in `createSystem`.
 *
 * Defaults to `sm` to match the dense control scale (buttons/inputs). Item
 * heights follow `CONTROL_HEIGHT`; see {@link itemHeight}.
 */
export const segmentGroupRecipe = defineSlotRecipe({
  slots: segmentGroupAnatomy.keys(),
  base: {
    root: {
      borderRadius: 'none',
      boxShadow: 'none',
      // A hair of inset so the indicator/segments don't sit flush to the track
      // edge (`2xs` = 2px on the named spacing scale).
      padding: '2xs',
    },
    item: {
      borderRadius: 'none',
      cursor: 'pointer',
      transition: 'background-color var(--chakra-durations-fast) var(--chakra-easings-ease-out)',
      // Hover feedback on the selectable segments only: the selected segment
      // keeps its indicator, and a disabled control stays inert. `bg.emphasized`
      // sits one step above the `bg.muted` track, matching the `interactive`
      // layerStyle.
      '&[data-state=unchecked]:not([data-disabled]):hover': {
        bg: 'bg.emphasized',
      },
    },
    indicator: {
      borderRadius: 'none',
      shadow: 'none',
    },
  },
  variants: {
    size: {
      xs: itemHeight('xs'),
      sm: itemHeight('sm'),
      md: itemHeight('md'),
      lg: itemHeight('lg'),
    },
  },
  defaultVariants: {
    size: 'sm',
  },
});
