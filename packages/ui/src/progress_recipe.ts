import { defineSlotRecipe } from '@chakra-ui/react';
import { progressAnatomy } from '@chakra-ui/react/anatomy';

/** Track heights in 4px increments. */
export const progressRecipe = defineSlotRecipe({
  className: 'chakra-progress',
  slots: progressAnatomy.keys(),
  variants: {
    size: {
      xs: { track: { h: '1' } },
      sm: { track: { h: '2' } },
      md: { track: { h: '3' } },
      lg: { track: { h: '4' } },
      xl: { track: { h: '5' } },
    },
  },
});
