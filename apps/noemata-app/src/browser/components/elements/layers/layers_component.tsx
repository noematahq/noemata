import { Box } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementLayers } from '@noemata/frames/shared/blocks/nodes/blocks/layers/layers_element.ts';

/**
 * Component for `@element/layers`. Stacks children on the same z-axis;
 * the first child sits at the back, later children render on top of it.
 *
 * The first child establishes the container's intrinsic size; subsequent
 * children are absolutely positioned and stretched to match.
 */
export const LayersComponent: ComponentElement<ElementLayers> = ({ children }) => {
  return (
    <Box position="relative" w="100%" h="100%">
      {children.map((layer, index) => (
        <Box
          key={index}
          position={index === 0 ? 'relative' : 'absolute'}
          inset={index === 0 ? undefined : 0}
          w="100%"
          h="100%"
          zIndex={index}
        >
          {layer}
        </Box>
      ))}
    </Box>
  );
};
