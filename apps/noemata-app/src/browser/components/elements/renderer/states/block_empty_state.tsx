import { Flex, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

/**
 * Shared "no data" state for a block that resolved successfully but has nothing
 * to show (a query that returned zero rows, an empty series, a null scalar).
 *
 * "Empty" is **component-detected**: each data component decides what counts as
 * empty for its shape and returns this in place of its normal render — so the
 * messaging and styling stay consistent across blocks without the runtime
 * needing a first-class empty state. Centered, muted, and sized to fill the
 * block's area so it doesn't collapse.
 *
 * Carries `data-reserve-skip` so the height-reservation recorder (see
 * `use_reservations`) does not measure this transient render — recording the
 * short empty height would clobber the block's real settled footprint, making
 * the next load's skeleton and reserved `min-height` under-reserve. The block's
 * reserved `min-height` is still *applied* to the wrapper, so an empty result
 * keeps the prior footprint instead of collapsing and reflowing its siblings.
 *
 * @example
 * ```tsx
 * if (rows.length === 0) {
 *   return <BlockEmptyState label="No rows match this query" />;
 * }
 * ```
 */
export function BlockEmptyState({
  label = 'No data',
  minHeight = '16',
  children,
}: {
  /** Short, block-specific message. Defaults to "No data". */
  label?: string;
  /**
   * Floor height so the empty state keeps the block's footprint when standalone;
   * in a definite-height container (a reserved grid cell) it fills via
   * `height:100%` regardless. Defaults to a compact two-line box; height-filling
   * data components (plot, treemap, …) pass their own resolved `min-height`.
   */
  minHeight?: string | number;
  /** Optional call-to-action (e.g. a button to widen the time range). */
  children?: ReactNode;
}) {
  return (
    <Flex
      data-testid="block-empty"
      data-reserve-skip=""
      align="center"
      justify="center"
      height="100%"
      width="100%"
      minHeight={minHeight}
      p="md"
    >
      <Stack align="center" gap="xs" textAlign="center">
        <Text textStyle="captionUppercase">{label}</Text>
        {children}
      </Stack>
    </Flex>
  );
}
