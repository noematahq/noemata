import { Box, Text } from '@chakra-ui/react';

/** A centered caption filling a debug panel tab that has nothing to list. */
export function TabEmptyState({ children }: { children: string }) {
  return (
    <Box display="grid" placeItems="center" padding="xl" height="100%">
      <Text textStyle="caption" color="fg.subtle" textAlign="center">
        {children}
      </Text>
    </Box>
  );
}
