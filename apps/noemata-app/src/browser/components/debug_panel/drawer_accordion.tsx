import { Accordion, HStack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

interface DrawerSectionProps {
  /** The accordion value that identifies the section. */
  value: string;
  title: ReactNode;
  /** Muted text after the title, such as a count. */
  meta?: string;
  children: ReactNode;
}

/**
 * One drawer accordion section. Its header toggles the body, which mounts on
 * the section's first open. The body has no padding.
 */
export function DrawerSection({ value, title, meta, children }: DrawerSectionProps) {
  return (
    <Accordion.Item value={value}>
      <Accordion.ItemTrigger>
        <Accordion.ItemIndicator />
        <HStack gap="xs" minW="0">
          <Text fontSize="sm" fontWeight="semibold" truncate>
            {title}
          </Text>
          {meta === undefined ? null : (
            <Text fontSize="sm" color="fg.subtle" flexShrink={0}>
              {meta}
            </Text>
          )}
        </HStack>
      </Accordion.ItemTrigger>
      <Accordion.ItemContent>
        <Accordion.ItemBody padding="none">{children}</Accordion.ItemBody>
      </Accordion.ItemContent>
    </Accordion.Item>
  );
}

/**
 * Renders independently controlled sections. `open` lists the sections open
 * on mount.
 */
export function DrawerAccordion({ open, children }: { open: string[]; children: ReactNode }) {
  return (
    <Accordion.Root multiple defaultValue={open} lazyMount unmountOnExit>
      {children}
    </Accordion.Root>
  );
}
