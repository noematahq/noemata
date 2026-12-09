import { Box, Spinner } from '@chakra-ui/react';

interface TypeaheadLoadingIndicatorProps {
  visible: boolean;
}

/**
 * Small fixed-width spinner slot for a typeahead input's trailing edge.
 *
 * The slot is always laid out at the same size so toggling visibility never
 * shifts surrounding content. The spinner fades in/out via opacity so it
 * doesn't draw the eye away from typing — the indicator is a hint that results
 * are in flight (the stale list stays visible underneath), not a demand for
 * attention. Shared across the search bar, command palette, and option element
 * so the loading affordance reads the same everywhere.
 */
export function TypeaheadLoadingIndicator({ visible }: TypeaheadLoadingIndicatorProps) {
  return (
    <Box
      boxSize="4"
      display="flex"
      alignItems="center"
      justifyContent="center"
      flexShrink={0}
      opacity={visible ? 1 : 0}
      transition="opacity 0.15s"
      aria-hidden={!visible}
      aria-label={visible ? 'Loading' : undefined}
      role={visible ? 'status' : undefined}
    >
      <Spinner size="xs" borderWidth="1.5px" />
    </Box>
  );
}
