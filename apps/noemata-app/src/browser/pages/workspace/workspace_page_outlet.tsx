import { Box } from '@chakra-ui/react';
import { Outlet, useChildMatches } from '@tanstack/react-router';

/**
 * Renders the active workspace child route with a fade-in. The rendered child
 * route key keeps a pending navigation from remounting the current page.
 */
export function WorkspacePageOutlet() {
  const page = useChildMatches({ select: (matches): string | undefined => matches[0]?.routeId });
  return (
    <Box key={page} height="100%" minH="0" bg="bg" animationStyle="reveal">
      <Outlet />
    </Box>
  );
}
