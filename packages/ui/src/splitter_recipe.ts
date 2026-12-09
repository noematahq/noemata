import { defineSlotRecipe } from '@chakra-ui/react';
import { splitterAnatomy } from '@chakra-ui/react/anatomy';

/** The separator uses the blue focus-ring token on hover. The hidden indicator leaves the resize trigger's hit area intact. */
export const splitterRecipe = defineSlotRecipe({
  className: 'chakra-splitter',
  slots: splitterAnatomy.keys(),
  base: {
    resizeTrigger: {
      colorPalette: 'blue',
      _hover: {
        '--splitter-border-color': 'colors.colorPalette.focusRing',
      },
    },
    resizeTriggerIndicator: {
      display: 'none',
    },
  },
});
