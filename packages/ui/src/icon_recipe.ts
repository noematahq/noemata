import { defineRecipe } from '@chakra-ui/react';

/**
 * Icon treatment: never squish in a flex row, and add a `2xs` step (10px) below
 * Chakra's `xs` (12px) for the extended `Size` scale. The rest of the size scale
 * (`xs`–`2xl`) and the `inherit` default come from Chakra's icon recipe via the
 * deep merge in `createSystem`.
 */
export const iconRecipe = defineRecipe({
  base: {
    flexShrink: 0,
  },
  variants: {
    size: {
      '2xs': { boxSize: '2.5' }, // 10px
    },
  },
});
