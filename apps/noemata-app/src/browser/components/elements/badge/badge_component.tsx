import { Badge, Box } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementBadge } from '@noemata/frames/shared/blocks/nodes/blocks/badge/badge_element.ts';
import type { BadgeVariant } from '@noemata/frames-schema/blocks/nodes/blocks/badge/badge_schema.ts';
import { NamedIcon } from '../util/named_icon.tsx';
import { resolveNodePalette } from '../util/resolve_color_token.ts';

/**
 * Map a badge's semantic color + authored variant onto the `Badge` recipe's
 * `colorPalette` + `variant` + `color`, so a colored badge gets the same
 * tinted fill (or bar, or outline) and readable foreground as the rest of the
 * design system instead of a hand-tuned pair that bypasses the recipe.
 *
 * Rules by color, on top of the authored variant:
 * - `muted` always renders as an outlined ghost chip (`outline` + `fg.muted`)
 *   for the `default` authored variant, and keeps `fg.muted` for `outline`
 *   and `level` so those variants read as neutral rather than as body text.
 * - `inverted` renders as a solid dark chip for the `default` authored
 *   variant; the `outline` and `level` variants keep their own treatments.
 * - Every other color uses the authored variant directly (`surface` for
 *   `default`, `outline` for `outline`, `level` for `level`).
 */
function resolveBadgeStyle(
  color: BackgroundColor | undefined,
  variant: Exclude<BadgeVariant, 'status'>,
): {
  colorPalette: string;
  variant: 'surface' | 'solid' | 'outline' | 'level';
  textColor?: string;
} {
  const colorPalette = resolveNodePalette(color);
  const mutedTextColor = color === 'muted' ? 'fg.muted' : undefined;
  if (variant === 'outline') {
    return { colorPalette, variant: 'outline', textColor: mutedTextColor };
  }
  if (variant === 'level') {
    return { colorPalette, variant: 'level', textColor: mutedTextColor };
  }
  switch (color) {
    case 'muted':
      return { colorPalette, variant: 'outline', textColor: 'fg.muted' };
    case 'inverted':
      return { colorPalette, variant: 'solid' };
    default:
      return { colorPalette, variant: 'surface' };
  }
}

export const BadgeComponent: ComponentElement<ElementBadge> = ({
  title,
  color,
  variant,
  iconType,
}) => {
  const iconNode = iconType ? <NamedIcon name={iconType} size="xs" /> : null;

  if (variant === 'status') {
    // Inline layout with `vertical-align: middle` on the indicator: per CSS
    // spec, that aligns the box's midpoint to the parent's baseline + half
    // the x-height (the visual centre of lowercase text). A flex-centered
    // Chakra Status.Root instead aligns to the line-box midpoint, which for
    // this monospace font sits ~1px above the x-height midpoint.
    //
    // `minW="0"` + `truncate` let the badge shrink and ellipsize when its flex
    // row is too narrow, such as a panel header's aside on a quarter-width card.
    return (
      <Box
        as="span"
        colorPalette={resolveNodePalette(color)}
        display="inline-block"
        minW="0"
        maxW="full"
        truncate
      >
        <Box
          as="span"
          display="inline-block"
          boxSize="2"
          borderRadius="full"
          // The gray palette's solid is near white in dark mode, which reads as emphasis.
          bg={color === 'muted' ? 'fg.subtle' : 'colorPalette.solid'}
          verticalAlign="middle"
          me="sm"
        />
        {iconNode !== null && (
          <Box as="span" display="inline-block" verticalAlign="middle" me="xs">
            {iconNode}
          </Box>
        )}
        {title}
      </Box>
    );
  }

  const style = resolveBadgeStyle(color, variant);

  return (
    <Badge
      colorPalette={style.colorPalette}
      variant={style.variant}
      color={style.textColor}
      minW="0"
      maxW="full"
    >
      {iconNode}
      <Box as="span" truncate>
        {title}
      </Box>
    </Badge>
  );
};
