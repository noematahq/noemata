import { Button } from '@chakra-ui/react';
import { useContext } from 'react';
import { linkColorStyle } from '@noemata/ui';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementButton } from '@noemata/frames/shared/blocks/nodes/blocks/button/button_element.ts';
import { TintedSurfaceContext } from '../tinted_surface.ts';
import { IconText } from '../util/icon_text.tsx';
import {
  resolveBackgroundColorTokens,
  resolveTextColorToken,
} from '../util/resolve_color_token.ts';

export const ButtonComponent: ComponentElement<ElementButton> = ({
  title,
  size,
  variant,
  color,
  background,
  disabled,
  busy,
  icon,
  onClick,
  ariaHasPopup,
  ariaExpanded,
  children,
}) => {
  // An authored `background` replaces the variant's fill and, unless `color`
  // is set, its text color; without one the `primary`/`secondary` recipe
  // variant supplies both, tinted by the surface the button sits on.
  const tintedSurface = useContext(TintedSurfaceContext);
  const surface = background === undefined ? undefined : resolveBackgroundColorTokens(background);
  const fill =
    surface === undefined
      ? { tint: tintedSurface?.fill, colorPalette: tintedSurface?.colorPalette }
      : { bg: surface.bg };
  const resolvedColor = resolveTextColorToken(color) ?? surface?.fg;

  return (
    <>
      <Button
        size={size}
        variant={variant}
        {...fill}
        // A `link` button colors its underline along with its text.
        {...(variant === 'link' && resolvedColor !== undefined
          ? { css: linkColorStyle(resolvedColor) }
          : { color: resolvedColor })}
        disabled={disabled}
        loading={busy}
        onClick={onClick}
        aria-haspopup={ariaHasPopup}
        aria-expanded={ariaExpanded}
      >
        {icon === undefined ? title : <IconText icon={icon}>{title}</IconText>}
      </Button>
      {children}
    </>
  );
};
