import type { ReactNode } from 'react';
import { Box, Spinner } from '@chakra-ui/react';

interface LoadingIndicatorProps {
  loading: boolean;
  /** The top-bar control the spinner is overlaid on (e.g. the debug button). */
  children: ReactNode;
}

/**
 * Overlays a spinner on a top-bar control while `loading` is true. The control
 * dims and stays clickable through the overlay. Both transitions change only
 * opacity, so the indicator doesn't move the neighbouring buttons.
 */
export function LoadingIndicator({ loading, children }: LoadingIndicatorProps) {
  return (
    <Box position="relative" display="inline-flex">
      <Box opacity={loading ? 0.25 : 1} transition="opacity 0.15s">
        {children}
      </Box>
      <Box
        position="absolute"
        inset="0"
        display="flex"
        alignItems="center"
        justifyContent="center"
        pointerEvents="none"
        opacity={loading ? 1 : 0}
        transition="opacity 0.15s"
        aria-hidden={!loading}
        aria-label={loading ? 'Loading' : undefined}
        role={loading ? 'status' : undefined}
      >
        <Spinner size="xs" color="colorPalette.500" colorPalette="brand" borderWidth="2px" />
      </Box>
    </Box>
  );
}
