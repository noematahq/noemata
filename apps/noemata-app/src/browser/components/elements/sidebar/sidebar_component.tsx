import { Box, Flex, Heading } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementSidebar } from '@noemata/frames/shared/blocks/nodes/blocks/sidebar/sidebar_element.ts';
import { IconButton } from '../../../ui/icon_button.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';
import { dimensionStyles } from '../util/dimension.ts';
import { DataIcon } from '../util/data_icon.tsx';
import { edgeRule, outlineRule } from '../../../ui/rule.ts';

/** Default open width when the author doesn't set one via `BoxSizeProps`. */
const DEFAULT_OPEN_WIDTH = '64c';

/** The collapse glyph is fixed; the reopen glyph (`icon`) is authored. */
const OPEN_ICON = 'square-arrow-left';

export const SidebarComponent: ComponentElement<ElementSidebar> = (props) => {
  const { title, open, setOpen, icon, padding, width, height, children } = props;

  // The toggle sits first in the header — top-left in both states — so it never
  // shifts as the rail widens or narrows. It only renders when the binding is
  // writable; a read-only `open` pins the state with no affordance.
  const toggle = setOpen ? (
    <Tooltip
      content={open ? 'Collapse sidebar' : title ? `Expand ${title}` : 'Expand sidebar'}
      showArrow
      openDelay={200}
    >
      <IconButton
        variant="ghost"
        size="sm"
        flexShrink="0"
        aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'}
        onClick={() => setOpen(!open)}
      >
        <DataIcon name={open ? OPEN_ICON : icon} />
      </IconButton>
    </Tooltip>
  ) : null;

  return (
    <Flex
      flexDirection="column"
      flexShrink="0"
      alignSelf="stretch"
      minH="0"
      {...outlineRule('border')}
      bg="bg.panel"
      overflow="hidden"
      {...dimensionStyles(open ? (width ?? DEFAULT_OPEN_WIDTH) : 'auto', height)}
    >
      {/* Padding lives on the header/body, not the root, so the header's bottom
          border runs edge to edge rather than being inset by the padding. */}
      <Flex
        flexShrink="0"
        alignItems="center"
        gap="sm"
        px={padding}
        pt={padding}
        pb="sm"
        {...edgeRule('bottom', 'border')}
      >
        {toggle}
        {open && title ? (
          <Heading size="sm" flex="1" minW="0" truncate textAlign="end">
            {title}
          </Heading>
        ) : null}
      </Flex>
      <Box
        flex="1"
        minH="0"
        overflowY="auto"
        textAlign="end"
        px={padding}
        pt={padding}
        pb={padding}
        display={open ? undefined : 'none'}
      >
        {children}
      </Box>
    </Flex>
  );
};
