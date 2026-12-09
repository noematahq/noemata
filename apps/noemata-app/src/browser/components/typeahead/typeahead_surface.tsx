import { Box, type BoxProps } from '@chakra-ui/react';
import { forwardRef } from 'react';
import { edgeRule } from '../../ui/rule.ts';

export type TypeaheadSurfaceProps = BoxProps;

/**
 * The floating surface chrome for an input-anchored typeahead dropdown (the
 * search popover). It sits flush under the input, so it reads as one continuous
 * bordered container: square (no radius), with left/right/bottom borders only —
 * the input's own bottom border is the top edge. Positioning is left to the
 * caller, who spreads `position`/`top`/`left`/`width`. `forwardRef` so callers
 * can keep a handle for outside-click detection.
 */
export const TypeaheadSurface = forwardRef<HTMLDivElement, TypeaheadSurfaceProps>(
  function TypeaheadSurface(props, ref) {
    return (
      <Box
        ref={ref}
        bg="bg.panel"
        {...edgeRule(['start', 'end', 'bottom'], 'border', { also: '{shadows.lg}' })}
        borderRadius="none"
        overflow="hidden"
        animationStyle="overlay-in"
        {...props}
      />
    );
  },
);
