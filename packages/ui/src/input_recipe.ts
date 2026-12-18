import { defineRecipe } from '@chakra-ui/react';
import { CONTROL_HEIGHT, type ControlSize } from './control_height.ts';

/**
 * Inputs default to `sm` rather than Chakra's `md` so form fields sit at the
 * same dense scale as the rest of the UI. Callers can still pass an explicit
 * `size` to step up.
 *
 * The `outline` variant (Chakra's default) hard-sets `bg: transparent`; we
 * override it to `bg.panel` so every input reads as one consistent filled
 * control across the app, matching the `TypeaheadInput`/`TypeaheadSurface`
 * family rather than going transparent against the page. It must live on the
 * variant, not `base`, since the variant is applied last and would otherwise
 * win. `subtle` (own `bg.muted`) and `flushed` (intentionally transparent
 * underline) are left as Chakra defines them.
 *
 * Focus recolors the existing 1px border rather than adding Chakra's inset
 * focus ring (`focusVisibleRing: inside`), so a field keeps its weight instead
 * of appearing to thicken when focused. An expanded input takes the
 * `border.emphasized` color of the popover it opened, and takes it on hover too.
 *
 * Each size takes its height from `CONTROL_HEIGHT`, so an input matches a
 * button of the same size, and its text style. Padding comes from Chakra's
 * input recipe via the deep merge in `createSystem`.
 */
export const inputRecipe = defineRecipe({
  variants: {
    size: Object.fromEntries(
      (Object.keys(CONTROL_HEIGHT) as ControlSize[]).map((size) => [
        size,
        { '--input-height': `sizes.${CONTROL_HEIGHT[size]}`, textStyle: size },
      ]),
    ) as Record<ControlSize, { '--input-height': string; textStyle: ControlSize }>,
    variant: {
      outline: {
        bg: 'bg.panel',
        focusVisibleRing: 'none',
        _focusVisible: { borderColor: 'var(--focus-color)' },
        // An input that opens a listbox or popover matches the outline of the
        // surface it opened while open.
        _expanded: { borderColor: 'border.emphasized' },
        // Hovering such an input previews that outline, as the combobox does.
        '&[aria-haspopup]:not([disabled]):hover': { borderColor: 'border.emphasized' },
      },
    },
  },
  base: {
    borderRadius: 'none',
  },
  defaultVariants: {
    size: 'sm',
  },
});
