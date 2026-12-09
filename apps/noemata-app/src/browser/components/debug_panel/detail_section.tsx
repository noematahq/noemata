import { HStack, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

/** A labelled section within the debug-panel detail view. */
export function DetailSection({
  title,
  count,
  children,
}: {
  title: string;
  /** Item count rendered muted beside the title. */
  count?: number;
  children: ReactNode;
}) {
  return (
    <Stack gap="sm">
      <HStack gap="xs">
        <Text fontSize="sm" fontWeight="semibold">
          {title}
        </Text>
        {count != null ? (
          <Text fontSize="sm" color="fg.subtle">
            {count}
          </Text>
        ) : null}
      </HStack>
      {children}
    </Stack>
  );
}
