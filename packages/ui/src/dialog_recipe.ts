import { defineSlotRecipe } from '@chakra-ui/react';
import { dialogAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Square dialog surface with body text at the default size. Chakra supplies
 * sizing, shadow, and animation through the recipe merge in `createSystem`.
 */
export const dialogRecipe = defineSlotRecipe({
  className: 'chakra-dialog',
  slots: dialogAnatomy.keys(),
  base: {
    content: {
      borderRadius: 'none',
      textStyle: 'md',
    },
  },
});
