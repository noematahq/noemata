import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { outlineRule } from '../../../ui/rule.ts';

export interface FloatingCardPosition {
  /** Position in px, relative to the chart container. */
  x: number;
  y: number;
}

/**
 * Absolute-positioned, non-interactive card shell shared by the chart hover
 * tooltips (graph, treemap, pie/donut/arc/sunburst). Callers supply the body.
 */
export function FloatingCard({
  position,
  children,
}: {
  position: FloatingCardPosition;
  children: ReactNode;
}) {
  return (
    <Box
      position="absolute"
      left={`${position.x}px`}
      top={`${position.y}px`}
      bg="bg.panel"
      {...outlineRule('border')}
      borderRadius="md"
      px="md"
      py="sm"
      fontSize="xs"
      color="fg"
      pointerEvents="none"
      zIndex={100}
      maxW="280px"
      boxShadow="lg"
    >
      {children}
    </Box>
  );
}
