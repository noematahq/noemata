import { HStack, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

/** Groups the sections shown beneath an open publish-tree row. */
export function PublishDetail({ children }: { children: ReactNode }) {
  return (
    <Stack gap="lg" paddingY="md" paddingEnd="md">
      {children}
    </Stack>
  );
}

/** Renders a titled section of row details, with optional content beside the title. */
export function PublishDetailSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Stack gap="sm">
      <HStack gap="sm" minH="5">
        <Text textStyle="sm" fontWeight="medium" color="fg.muted">
          {title}
        </Text>
        {aside}
      </HStack>
      {children}
    </Stack>
  );
}
