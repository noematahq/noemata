import { Box, type BoxProps } from '@chakra-ui/react';
import type { ElementBoxProps } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { TintedSurfaceProvider } from '../tinted_surface_provider.tsx';
import { useBoxView } from './use_box_view.ts';

type BoxViewProps = Omit<BoxProps, 'css' | 'ref'> & { box: ElementBoxProps; fitWidth?: boolean };

/** Renders `box` on a Chakra `Box`. Other props, such as `as`, pass through to it. */
export function BoxView({ box, fitWidth, children, ...rest }: BoxViewProps) {
  const { ref, surface, css, styleProps } = useBoxView({ ...box, fitWidth });
  return (
    <Box {...rest} {...styleProps} ref={ref} css={css}>
      <TintedSurfaceProvider surface={surface}>{children}</TintedSurfaceProvider>
    </Box>
  );
}
