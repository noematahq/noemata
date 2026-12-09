import { Box, Collapsible, Icon } from '@chakra-ui/react';
import { useState, type ReactNode } from 'react';
import { LuChevronRight } from 'react-icons/lu';

interface ItemDisclosureProps {
  label: ReactNode;
  summary?: ReactNode;
  right?: ReactNode;
  /**
   * Names the row for assistive tech. Needed where the visible text is only a
   * preview of the body (the thinking row).
   */
  ariaLabel?: string;
  children: ReactNode;
}

/** A collapsible thinking / tool row: a header that toggles a detail body. */
export function ItemDisclosure({
  label,
  summary,
  right,
  ariaLabel,
  children,
}: ItemDisclosureProps) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={(details) => setOpen(details.open)}>
      <Collapsible.Trigger
        display="flex"
        alignItems="center"
        gap="sm"
        width="100%"
        textAlign="start"
        px="2xs"
        py="xs"
        borderRadius="xs"
        layerStyle="interactive"
        aria-label={ariaLabel}
      >
        <Icon
          as={LuChevronRight}
          boxSize="3"
          flexShrink="0"
          color="fg.subtle"
          transform={open ? 'rotate(90deg)' : undefined}
          transitionProperty="transform"
          transitionDuration="fast"
        />
        {label}
        {summary}
        {right}
      </Collapsible.Trigger>
      <Collapsible.Content>
        <Box pt="xs" pb="sm" pl="6">
          {children}
        </Box>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
