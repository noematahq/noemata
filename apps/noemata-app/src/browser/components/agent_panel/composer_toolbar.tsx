import { Box, HStack, Menu, Portal } from '@chakra-ui/react';
import { forwardRef, Fragment, type ReactNode } from 'react';
import { LuEllipsis } from 'react-icons/lu';
import { IconButton, type IconButtonProps } from '../../ui/icon_button.tsx';
import { useRowOverflow } from '../elements/util/use_row_overflow.ts';

/** A control of the composer toolbar, rendered inline or in the overflow menu. */
export interface ToolbarItem {
  key: string;
  /** The text the inline control shows. A change re-measures the toolbar. */
  label: string;
  /** The control as a button in the toolbar. */
  inline: ReactNode;
  /** The control as items of the overflow menu. */
  menu: ReactNode;
}

/** The overflow menu button. `Menu.Trigger asChild` passes it the open handler and ref. */
const OverflowTrigger = forwardRef<HTMLButtonElement, IconButtonProps>(
  function OverflowTrigger(props, ref) {
    return (
      <IconButton ref={ref} size="xs" aria-label="More options" {...props}>
        <LuEllipsis />
      </IconButton>
    );
  },
);

/**
 * Lays out the composer controls in one row. Controls that do not fit beside
 * `trailing` move into an overflow menu, last control first. `trailing` holds
 * the controls that stay visible at every width, such as the send button.
 */
export function ComposerToolbar({
  items,
  trailing,
}: {
  items: readonly ToolbarItem[];
  trailing: ReactNode;
}) {
  const itemsKey = items.map((item) => `${item.key}\u0000${item.label}`).join('\u0001');
  const { rowRef, measureRef, measuring, shown } = useRowOverflow(itemsKey, items.length);
  const hidden = items.slice(shown);
  const inlineItems = (list: readonly ToolbarItem[]) =>
    list.map((item) => (
      <Box key={item.key} flexShrink={0}>
        {item.inline}
      </Box>
    ));
  return (
    <HStack gap="xs" px="xs" pb="xs" minW="0">
      <Box position="relative" flex="1" minW="0">
        <HStack ref={rowRef} gap="xs" overflow="hidden">
          {inlineItems(items.slice(0, shown))}
          {hidden.length > 0 ? (
            <Menu.Root positioning={{ placement: 'top-start' }}>
              <Menu.Trigger asChild>
                <OverflowTrigger />
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>
                    {hidden.map((item) => (
                      <Fragment key={item.key}>{item.menu}</Fragment>
                    ))}
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          ) : null}
        </HStack>
        {measuring ? (
          <HStack
            ref={measureRef}
            gap="xs"
            position="absolute"
            top="0"
            left="0"
            visibility="hidden"
            pointerEvents="none"
            aria-hidden
          >
            {inlineItems(items)}
            <OverflowTrigger />
          </HStack>
        ) : null}
      </Box>
      <HStack gap="sm" flexShrink={0}>
        {trailing}
      </HStack>
    </HStack>
  );
}
