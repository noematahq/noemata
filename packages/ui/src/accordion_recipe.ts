import { defineSlotRecipe } from '@chakra-ui/react';
import { accordionAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Accordion headers read as clickable: the item trigger picks up the house
 * `interactive` layer style (hover, press, pointer, keyboard focus) over
 * Chakra's base trigger styles, and tightens the indicator/title gap to the
 * `sm` step. The trigger renders its indicator ahead of the title (the
 * component orders the children), so the disclosure chevron leads.
 *
 * `layerStyle` composes inside a recipe slot — Chakra's own accordion recipe
 * uses the same lever for `_disabled`.
 *
 * We flush the trigger — no inline inset, square corners — so its indicator
 * lines up with the panel content beneath it and the hover fill reads as a
 * full-width bar rather than a rounded chip. Each override sits on the layer
 * Chakra sets that property (a variant beats base, so mismatching the layer
 * silently reverts): `borderRadius` and inline padding on `base.itemTrigger`
 * (Chakra's base sets the radius, and never sets trigger `px` for the default
 * variant), the block padding and text size on the `size` variant (that's where
 * Chakra sets `itemTrigger.py`/`textStyle`). The indicator scales with the
 * trigger text via `em`.
 */
export const accordionRecipe = defineSlotRecipe({
  slots: accordionAnatomy.keys(),
  base: {
    root: {
      display: 'flex',
      flexDir: 'column',
      gap: 'sm',
    },
    item: {
      border: 'none',
    },
    itemTrigger: {
      layerStyle: 'interactive',
      gap: 'sm',
      paddingInline: 'none',
      borderRadius: 'none',
    },
    itemBody: {
      paddingBlock: 'sm',
    },
  },
  variants: {
    size: {
      md: {
        itemTrigger: {
          textStyle: 'sm',
          paddingBlock: '2xs',
        },
      },
    },
  },
});
