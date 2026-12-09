import { Box, Collapsible, Icon } from '@chakra-ui/react';
import type { ComponentProps, ReactNode } from 'react';
import { LuChevronRight } from 'react-icons/lu';

function DisclosureChevron({ open }: { open: boolean }) {
  return (
    <Icon
      as={LuChevronRight}
      boxSize="3.5"
      flexShrink="0"
      color="fg.subtle"
      transform={open ? 'rotate(90deg)' : undefined}
      transitionProperty="transform"
      transitionDuration="fast"
    />
  );
}

/**
 * The debug panel's disclosure row trigger: a full-width interactive row with
 * the rotating chevron. Layout overrides (padding, flex) pass through to the
 * underlying `Collapsible.Trigger`.
 */
export function DisclosureTrigger({
  open,
  children,
  ...rest
}: { open: boolean; children: ReactNode } & ComponentProps<typeof Collapsible.Trigger>) {
  return (
    <Collapsible.Trigger
      display="flex"
      alignItems="center"
      gap="sm"
      width="100%"
      textAlign="start"
      paddingY="xs"
      layerStyle="interactive"
      {...rest}
    >
      <DisclosureChevron open={open} />
      {children}
    </Collapsible.Trigger>
  );
}

/**
 * Indented disclosure content hanging off a vertical guide line under its
 * trigger row — the debug panel's flat alternative to bordered cards.
 */
export function GuideLineContent({ children }: { children: ReactNode }) {
  return (
    <Box
      paddingLeft="lg"
      borderLeftWidth="2px"
      borderLeftColor="border"
      marginLeft="xs"
      paddingY="xs"
    >
      {children}
    </Box>
  );
}
