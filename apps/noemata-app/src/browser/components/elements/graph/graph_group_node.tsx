import { memo } from 'react';
import type { NodeProps, Node } from '@xyflow/react';
import { Box, Text, chakra } from '@chakra-ui/react';
import { GROUP_PADDING } from './graph_constants.ts';

export interface GraphGroupData {
  label: string;
  width: number;
  height: number;
  /** Whether the caption activates the group's `click` triggerable. */
  clickable?: boolean;
  /** `aria-haspopup` advertised on a clickable caption. */
  ariaHasPopup?: React.AriaAttributes['aria-haspopup'];
  [key: string]: unknown;
}

/**
 * Renders a labelled box behind one group's vertices. The layout reserves
 * space above the vertices for the caption. When `clickable` is set, the
 * caption is a button.
 */
export const GraphGroupNodeComponent = memo(function GraphGroupNodeComponent({
  data,
}: NodeProps<Node<GraphGroupData>>) {
  const { label, clickable } = data;
  const caption = (
    <Text textStyle="caption" lineHeight={`${GROUP_PADDING.top}px`} truncate title={label}>
      {label}
    </Text>
  );

  return (
    <Box
      w={`${data.width}px`}
      h={`${data.height}px`}
      borderRadius="lg"
      bg="bg.subtle"
      border="1px solid"
      borderColor="border"
      userSelect="none"
    >
      {!clickable ? (
        <Box px="md">{caption}</Box>
      ) : (
        // The node wrapper passes pointer events through, and the button takes
        // them back. Its click reaches ReactFlow's `onNodeClick` on the wrapper.
        <chakra.button
          type="button"
          layerStyle="interactive"
          pointerEvents="auto"
          display="block"
          maxW="full"
          px="md"
          borderTopRadius="lg"
          textAlign="start"
          aria-haspopup={data.ariaHasPopup}
        >
          {caption}
        </chakra.button>
      )}
    </Box>
  );
});
