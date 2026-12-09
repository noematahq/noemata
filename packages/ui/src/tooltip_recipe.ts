import { defineSlotRecipe } from '@chakra-ui/react';
import { tooltipAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Uses the panel background, body text color, and border. The arrow uses the
 * same border. Chakra supplies sizing, shadow, and animation through the
 * recipe merge in `createSystem`.
 */
export const tooltipRecipe = defineSlotRecipe({
  className: 'chakra-tooltip',
  slots: tooltipAnatomy.keys(),
  base: {
    content: {
      '--tooltip-bg': 'colors.bg.panel',
      color: 'fg',
      borderWidth: '1px',
      borderColor: 'border',
      borderRadius: 'none',
      fontWeight: 'normal',
    },
    arrowTip: {
      borderColor: 'border',
    },
  },
});
