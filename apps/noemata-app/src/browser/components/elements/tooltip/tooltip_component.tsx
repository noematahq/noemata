import { Box, Icon, type BoxProps } from '@chakra-ui/react';
import { LuInfo } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementTooltip } from '@noemata/frames/shared/blocks/nodes/blocks/tooltip/tooltip_element.ts';
import { Tooltip } from '../../../ui/tooltip.tsx';

/** Focusable, so keyboard readers can open the tooltip too. */
const TRIGGER_PROPS: BoxProps = {
  as: 'span',
  display: 'inline-flex',
  alignItems: 'center',
  cursor: 'help',
  tabIndex: 0,
  focusVisibleRing: 'outside',
};

export const TooltipComponent: ComponentElement<ElementTooltip> = ({ content, size, children }) => {
  if (content === undefined) {
    return <>{children}</>;
  }
  return (
    <Tooltip content={content} showArrow openDelay={200} closeOnClick={false}>
      {children ? (
        // `minW="0"` lets the trigger shrink inside a flex row (a panel
        // header's aside), so a child that truncates, such as a badge, still can.
        <Box {...TRIGGER_PROPS} minW="0" maxW="full">
          {children}
        </Box>
      ) : (
        // The icon is `1em` of the trigger's font size, so a `size` matches the
        // text size of the label beside it.
        <Box
          {...TRIGGER_PROPS}
          flexShrink="0"
          fontSize={size}
          color="fg.muted"
          aria-label="More information"
        >
          <Icon boxSize=".875em" css={{ strokeWidth: 2.5 }}>
            <LuInfo />
          </Icon>
        </Box>
      )}
    </Tooltip>
  );
};
