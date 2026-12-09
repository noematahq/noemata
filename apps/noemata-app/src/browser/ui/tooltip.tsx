import {
  Tooltip as ChakraTooltip,
  Portal,
  type TooltipContentProps,
  type TooltipRootProps,
} from '@chakra-ui/react';
import * as React from 'react';

export interface TooltipProps extends TooltipRootProps {
  showArrow?: boolean;
  portalled?: boolean;
  portalRef?: React.RefObject<HTMLElement | null>;
  content: React.ReactNode;
  contentProps?: TooltipContentProps;
  disabled?: boolean;
  children: React.ReactNode;
  placement?: string;
  openDelay?: number;
}

export const Tooltip = React.forwardRef<HTMLDivElement, TooltipProps>(function Tooltip(props, ref) {
  const {
    showArrow,
    children,
    disabled,
    portalled = true,
    content,
    contentProps,
    portalRef,
    placement,
    ...rest
  } = props;

  if (disabled) return children;
  const rootProps = {
    ...rest,
    ...(placement ? { positioning: { placement } } : {}),
  } as TooltipRootProps;

  return (
    <ChakraTooltip.Root {...rootProps}>
      <ChakraTooltip.Trigger asChild>{children}</ChakraTooltip.Trigger>
      <Portal disabled={!portalled} container={portalRef}>
        <ChakraTooltip.Positioner>
          <ChakraTooltip.Content ref={ref} {...contentProps}>
            {showArrow && (
              <ChakraTooltip.Arrow>
                <ChakraTooltip.ArrowTip />
              </ChakraTooltip.Arrow>
            )}
            {content}
          </ChakraTooltip.Content>
        </ChakraTooltip.Positioner>
      </Portal>
    </ChakraTooltip.Root>
  );
});
