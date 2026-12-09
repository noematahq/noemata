import { Box, Text } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementPage } from '@noemata/frames/shared/blocks/nodes/blocks/page/page_element.ts';

/**
 * Renders `@element/page`: a full-height, padded container on a `bg.muted`
 * surface with an optional title above its body. The title stays fixed while
 * the body fills the remaining space, so frame pages fill their content area.
 * The title stays on one line and truncates with an ellipsis when it exceeds
 * the available width. Its full text appears on hover.
 */
export const PageComponent: ComponentElement<ElementPage> = (props) => {
  const { padding, title, children } = props;

  return (
    <Box
      minHeight="100%"
      display="flex"
      flexDirection="column"
      gap={padding}
      padding={padding}
      bg="bg.muted"
    >
      {title ? (
        <Text flexShrink="0" fontSize="xl" truncate title={title}>
          {title}
        </Text>
      ) : null}
      <Box flex="1" minH="0">
        {children}
      </Box>
    </Box>
  );
};
