import { defineSlotRecipe } from '@chakra-ui/react';
import { menuAnatomy } from '@chakra-ui/react/anatomy';

/**
 * Menu surface squared off to match the rest of the UI (inputs, combobox,
 * cards) — no rounded corners on the floating content or its items. Everything
 * else (bg, border, shadow, open/close animation) comes from Chakra's menu
 * recipe via the deep merge in `createSystem`.
 */
export const menuRecipe = defineSlotRecipe({
  slots: menuAnatomy.keys(),
  base: {
    content: {
      borderRadius: 'none',
    },
    item: {
      borderRadius: 'none',
    },
  },
});
