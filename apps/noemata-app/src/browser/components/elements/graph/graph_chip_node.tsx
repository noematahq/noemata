import { memo } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { Box, HStack, Text } from '@chakra-ui/react';
import { DataIcon } from '../util/data_icon.tsx';
import { resolveNodePalette } from '../util/resolve_color_token.ts';
import { CHIP_SIZES } from './graph_constants.ts';
import type { GraphNodeData } from './graph_node.tsx';

const HANDLE_STYLE = { opacity: 0, width: 1, height: 1 } as const;

/**
 * Chip vertex — a rectangular card with a status left-stripe, an optional
 * glyph, and the service name. Reads like a Jaeger / Grafana node-graph
 * vertex and fits longer names better than a circle.
 *
 * Handle positions follow the layout direction (passed via the node's
 * `sourcePosition`/`targetPosition`) so edges meet the card on the correct
 * side regardless of flow direction.
 */
export const GraphChipNodeComponent = memo(function GraphChipNodeComponent({
  data,
  sourcePosition = Position.Right,
  targetPosition = Position.Left,
}: NodeProps<Node<GraphNodeData>>) {
  const { width, height, fontSize } = CHIP_SIZES[data.chipSize];
  const palette = resolveNodePalette(data.color);
  const isNeutral = palette === 'gray';
  const stripe = isNeutral ? 'border.emphasized' : 'colorPalette.solid';
  const glyph = isNeutral ? 'fg.muted' : 'colorPalette.fg';

  return (
    <Box
      colorPalette={palette}
      display="flex"
      alignItems="stretch"
      w={`${width}px`}
      h={`${height}px`}
      borderRadius="lg"
      bg="bg.panel"
      border="1px solid"
      // `fg.subtle`, matching the edges: the chip sits on the same surface it
      // is filled with, so its outline is the only thing separating it from
      // the canvas, and a `border` token (1.27:1) barely draws one.
      borderColor="fg.subtle"
      boxShadow="xs"
      overflow="hidden"
      userSelect="none"
      cursor={data.clickable ? 'pointer' : undefined}
      aria-haspopup={data.clickable ? data.ariaHasPopup : undefined}
    >
      <Box w="3px" flexShrink={0} bg={stripe} />
      <HStack flex="1" minW={0} px="md" gap="sm">
        {data.iconType && (
          <Box color={glyph} display="flex" alignItems="center" flexShrink={0}>
            <DataIcon name={data.iconType} />
          </Box>
        )}
        <Text
          flex="1"
          minW={0}
          color="fg"
          fontSize={fontSize}
          fontWeight="medium"
          overflow="hidden"
          textOverflow="ellipsis"
          whiteSpace="nowrap"
          title={data.title}
        >
          {data.title}
        </Text>
      </HStack>

      <Handle type="target" position={targetPosition} style={HANDLE_STYLE} />
      <Handle type="source" position={sourcePosition} style={HANDLE_STYLE} />
    </Box>
  );
});
