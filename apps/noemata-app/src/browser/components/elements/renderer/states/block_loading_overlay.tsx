import { Box, Center, Spinner } from '@chakra-ui/react';

/**
 * "Revalidating" affordance for a block that **still has stale content on
 * screen** — a refetch in flight after the block had already resolved. A scrim
 * over the whole block (inside a {@link StaleFrame}): a slightly-opaque,
 * gently-breathing background dims the stale render while a centered spinner
 * signals that fresh data is loading. The stale content stays visible
 * underneath, just muted.
 *
 * Pure presentation — mounting it at all is the caller's decision, gated on
 * `useRevalidationDelay`. It cannot own that delay itself: the scrim *blocks*
 * pointer interaction and needs a positioned box around it, so both have to
 * wait out the same clock, and only the caller mounts both.
 *
 * First loads (no prior content) use {@link BlockSkeleton} instead.
 */
export function BlockLoadingOverlay() {
  return (
    <Center
      data-testid="block-loading-overlay"
      position="absolute"
      inset="0"
      animationStyle="reveal"
    >
      {/* Separate layer so only the scrim breathes, not the spinner. */}
      <Box position="absolute" inset="0" bg="bg.panel/65" animationStyle="pulse" />
      <Spinner size="md" color="fg.muted" borderWidth="2px" />
    </Center>
  );
}
