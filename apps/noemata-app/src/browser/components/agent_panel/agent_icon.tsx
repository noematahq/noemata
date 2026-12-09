import { Icon } from '@chakra-ui/react';
import { LuBot } from 'react-icons/lu';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { GradientIcon } from '../../ui/gradient_icon.tsx';

/**
 * Agent robot mark: the Lucide robot glyph under the brand gradient, so it is
 * the same drawing as the inactive icon it swaps with and differs only by the
 * fill. The outline follows the current text color (defaulting to `fg`, so it
 * flips for dark mode); override it via the `color` prop.
 *
 * `GradientIcon` fills every shape, which suits this glyph: the body is its one
 * closed shape, and the antenna, side nubs, and eyes are open strokes that
 * enclose no area to fill. The gradient only shows while `active` (or on
 * hover), fading in and out.
 */
export function AgentIcon({
  size = 'md',
  color = 'fg',
  active = true,
}: {
  size?: Size;
  color?: string;
  active?: boolean;
}) {
  return (
    <GradientIcon active={active}>
      <Icon size={size} color={color}>
        <LuBot />
      </Icon>
    </GradientIcon>
  );
}
