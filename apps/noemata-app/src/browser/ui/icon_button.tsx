import {
  IconButton as ChakraIconButton,
  type IconButtonProps as ChakraIconButtonProps,
  type SystemStyleObject,
} from '@chakra-ui/react';
import { forwardRef } from 'react';
import { ICON_BUTTON_GLYPH_VAR } from './icon_button_glyph.ts';

/**
 * Glyph size (a `boxSize` token) per button size, about 56% of the button's
 * height. Sizes without an entry use the button recipe's icon size. A
 * container can set {@link ICON_BUTTON_GLYPH_VAR} to size the glyphs of the
 * icon buttons inside it.
 */
const GLYPH_BOX_SIZE: Record<string, string> = {
  xs: '3.5',
  sm: '4',
  md: '4.5',
  lg: '4.5',
};

export interface IconButtonProps extends Omit<ChakraIconButtonProps, 'css'> {
  css?: SystemStyleObject;
}

/**
 * The app's icon button. It is a regular button — the full variant vocabulary
 * (`ghost`/`subtle`/`surface`/`outline`/`solid`/`plain` + the semantic
 * `primary`/`secondary`) and every fill/hover/active/focus state forward
 * straight to Chakra's `IconButton`, so it stays aligned with `Button` and the
 * shared `button` recipe. This wrapper only fixes the two icon-button-specific
 * deltas that aren't expressible as a variant: a circular shape and a glyph
 * sized to fill it. Both are overridable per instance.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { variant = 'ghost', size = 'sm', borderRadius = 'full', css, ...rest },
  ref,
) {
  const glyph = typeof size === 'string' ? GLYPH_BOX_SIZE[size] : undefined;
  const glyphCss: SystemStyleObject | undefined = glyph
    ? { '& svg': { boxSize: `var(${ICON_BUTTON_GLYPH_VAR}, {sizes.${glyph}})` } }
    : undefined;

  return (
    <ChakraIconButton
      ref={ref}
      variant={variant}
      size={size}
      borderRadius={borderRadius}
      css={{ ...glyphCss, ...css }}
      {...rest}
    />
  );
});
