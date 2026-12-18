import { defineSlotRecipe } from '@chakra-ui/react';
import { comboboxAnatomy } from '@chakra-ui/react/anatomy';
import { CONTROL_HEIGHT } from './control_height.ts';

/**
 * Combobox (the Option element) carries its own size scale separate from
 * `Input`, so it needs its own default to match the denser `sm` input sizing.
 *
 * `base` aligns the dropdown with the timerange picker's popover — a detached,
 * flat, bordered surface (square corners, hairline border) under a square
 * input:
 * - `control` + `input` are square (no radius), matching `TypeaheadInput`.
 * - `content` is square with a full 1px border, matching `popover_recipe`. The
 *   Option component positions it with a -1px gutter (`positioning` on
 *   `Combobox.Root`), so its top border overlaps the control's bottom border.
 * - `content` has no inner padding, so items sit edge-to-edge against the
 *   side borders (they keep their own inline padding, matching a compact
 *   `TypeaheadRow`) and the pinned error banner spans the full surface width.
 *
 * Each size takes its control height from `CONTROL_HEIGHT`, so a combobox
 * matches a button or input of the same size. The other size styles come from
 * Chakra's combobox recipe via the deep merge in `createSystem`.
 */
export const comboboxRecipe = defineSlotRecipe({
  slots: comboboxAnatomy.keys(),
  base: {
    control: {
      borderRadius: 'none',
      // Hovering anywhere on the control, the indicators included, darkens the
      // input's border to the color it takes while open.
      '&:hover:not([data-readonly], [data-disabled]) [data-part=input]': {
        borderColor: 'border.emphasized',
      },
    },
    // The indicator group overlays the input's end padding. Letting clicks
    // through its padding reaches the input, which opens the list and shows
    // its pointer cursor; the triggers inside stay clickable.
    indicatorGroup: {
      pointerEvents: 'none',
    },
    // The chevron matches the timerange picker's and the compare menu's:
    // the same glyph at input-icon size, in `fg.subtle`.
    trigger: {
      pointerEvents: 'auto',
      cursor: 'pointer',
      color: 'fg.subtle',
      '& svg': { boxSize: '3.5' },
    },
    clearTrigger: {
      cursor: 'pointer',
    },
    input: {
      borderRadius: 'none',
      // Focus recolors the 1px border, as on `Input`, instead of Chakra's 2px
      // ring. While open the border matches the dropdown's outline, so the two
      // read as one frame.
      focusVisibleRing: 'none',
      _focusVisible: { borderColor: 'var(--focus-color)' },
      _open: { borderColor: 'border.emphasized' },
    },
    content: {
      borderRadius: 'none',
      // The outline does not change the content dimensions.
      borderWidth: 0,
      outlineWidth: '1px',
      outlineStyle: 'solid',
      // The open field's border color. The outline is painted above the
      // items, so a hovered item's fill doesn't cover it.
      outlineColor: 'border.emphasized',
      outlineOffset: '-1px',
      // Override the default content inset (both the shorthand and the longhands
      // Chakra's recipe may emit) so the banner meets the content's side borders.
      padding: '0',
      paddingInline: '0',
      paddingBlock: '0',
      scrollSnapType: 'y mandatory',
    },
    item: {
      borderRadius: 'none',
      scrollSnapAlign: 'start',
    },
    // The empty/loading placeholder owns its own row sizing (it renders a
    // `TypeaheadEmptyState` matched to the item height), so strip Chakra's
    // default empty-slot padding — otherwise it stacks on top and the
    // placeholder ends up taller than a result row.
    empty: {
      padding: '0',
      paddingInline: '0',
      paddingBlock: '0',
    },
  },
  variants: {
    size: {
      xs: { root: { '--combobox-input-height': `sizes.${CONTROL_HEIGHT.xs}` } },
      sm: { root: { '--combobox-input-height': `sizes.${CONTROL_HEIGHT.sm}` } },
      md: { root: { '--combobox-input-height': `sizes.${CONTROL_HEIGHT.md}` } },
      lg: { root: { '--combobox-input-height': `sizes.${CONTROL_HEIGHT.lg}` } },
    },
    // Chakra's `outline` variant (the default) overrides the input slot's
    // `bg.panel` base with `bg: transparent`; restore it so the Option field
    // is a filled control matching the `Input`/typeahead family. (`content`
    // keeps Chakra's `bg.panel` base — the outline variant doesn't touch it.)
    variant: {
      outline: { input: { bg: 'bg.panel' } },
    },
  },
  defaultVariants: {
    size: 'sm',
  },
});
