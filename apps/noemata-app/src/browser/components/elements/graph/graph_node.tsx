import { memo } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import { Box, Text } from '@chakra-ui/react';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { GraphChipSize } from '@noemata/frames-schema/blocks/nodes/blocks/graph/graph_schema.ts';
import { DataIcon } from '../util/data_icon.tsx';
import { resolveNodePalette } from '../util/resolve_color_token.ts';
import { GRAPH_NODE_DIAMETER } from './graph_constants.ts';

const LABEL_MAX_WIDTH = 120;
const HANDLE_STYLE = { opacity: 0, width: 1, height: 1 } as const;

export interface GraphNodeData {
  title: string;
  /** Icon name for the vertex glyph — a Lucide name, or a language value. */
  iconType?: string;
  color?: BackgroundColor;
  /** Vertex activates the block's `click` triggerable — render as clickable. */
  clickable?: boolean;
  /** `aria-haspopup` advertised on clickable vertices. */
  ariaHasPopup?: React.AriaAttributes['aria-haspopup'];
  /** Footprint of a chip vertex; the graph is laid out with the same size. */
  chipSize: GraphChipSize;
  [key: string]: unknown;
}

export const GraphNodeComponent = memo(function GraphNodeComponent({
  data,
  sourcePosition = Position.Bottom,
  targetPosition = Position.Top,
}: NodeProps<Node<GraphNodeData>>) {
  const palette = resolveNodePalette(data.color);
  // Uncategorized nodes resolve to the neutral `gray` palette; give them a
  // calm border/glyph so a status-colored node always reads louder than an
  // unknown one (gray's `solid`/`fg` tokens are too bright on a dark canvas).
  const isNeutral = palette === 'gray';
  const ringColor = isNeutral ? 'border.emphasized' : 'colorPalette.solid';
  const glyphColor = isNeutral ? 'fg.muted' : 'colorPalette.fg';

  return (
    <Box
      colorPalette={palette}
      display="flex"
      flexDir="column"
      alignItems="center"
      userSelect="none"
      cursor={data.clickable ? 'pointer' : undefined}
      aria-haspopup={data.clickable ? data.ariaHasPopup : undefined}
    >
      <Box
        boxSize={`${GRAPH_NODE_DIAMETER}px`}
        borderRadius="full"
        bg="bg"
        border="2px solid"
        borderColor={ringColor}
        color={glyphColor}
        display="flex"
        alignItems="center"
        justifyContent="center"
        fontSize="md"
        fontWeight="semibold"
        overflow="hidden"
        position="relative"
      >
        {data.iconType ? (
          <DataIcon name={data.iconType} />
        ) : (
          <Text as="span" fontSize="md" fontWeight="semibold">
            {data.title.charAt(0).toUpperCase()}
          </Text>
        )}
      </Box>

      <Text
        mt="xs"
        fontSize="xs"
        fontWeight="medium"
        color="fg.muted"
        textAlign="center"
        maxW={`${LABEL_MAX_WIDTH}px`}
        overflow="hidden"
        textOverflow="ellipsis"
        whiteSpace="nowrap"
        title={data.title}
      >
        {data.title}
      </Text>

      {/* Hidden handles for edge connections; positions follow layout direction. */}
      <Handle type="target" position={targetPosition} style={HANDLE_STYLE} />
      <Handle type="source" position={sourcePosition} style={HANDLE_STYLE} />
    </Box>
  );
});
