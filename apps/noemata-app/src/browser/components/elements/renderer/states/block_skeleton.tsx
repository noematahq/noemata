import { Skeleton, Stack } from '@chakra-ui/react';

/**
 * The shape a first-load skeleton takes. Picked per block type by
 * {@link resolveBlockSkeletonVariant} so a loading plot reserves a chart-sized
 * area, a loading table shows header + rows, etc. `block` is the neutral
 * fallback for leaf/layout blocks.
 */
export type BlockSkeletonVariant = 'block' | 'chart' | 'table' | 'stat' | 'text';

/**
 * First-load placeholder for a block that is suspended with **no prior
 * resolved content** (a true first load — the component hasn't rendered yet,
 * so its own props aren't available). Shaped per block type so the placeholder
 * occupies roughly the block's eventual footprint, avoiding a collapse-then-
 * expand jump when the data lands.
 *
 * `minHeight` is the renderer's persisted reservation for this slot (measured
 * on a previous settle), used when known so the skeleton matches the real
 * content height exactly; otherwise each variant falls back to an intrinsic
 * size. Chakra's `Skeleton` carries its own pulse animation and respects the
 * global reduced-motion guard.
 *
 * Refetches that already have content use {@link BlockLoadingOverlay} over the
 * stale render instead.
 */
export function BlockSkeleton({
  variant = 'block',
  minHeight,
}: {
  variant?: BlockSkeletonVariant;
  minHeight?: number;
}) {
  const minH = minHeight !== undefined ? `${minHeight}px` : undefined;

  switch (variant) {
    case 'chart':
      // Fill a definite-height container (e.g. a grid cell holding its reserved
      // height); fall back to the chart's own min-height when standalone.
      return (
        <Skeleton
          data-testid="block-skeleton"
          width="100%"
          height="100%"
          minHeight={minH ?? '200px'}
          borderRadius="md"
        />
      );

    case 'table':
      // The table is height-filling: fill a definite-height container (a fixed
      // grid cell) and fall back to the header + rows' own height when
      // standalone (`height:100%` resolves to `auto` in an auto-height parent).
      return (
        <Stack data-testid="block-skeleton" gap="xs" width="100%" height="100%" minHeight={minH}>
          <Skeleton height="6" borderRadius="sm" flexShrink={0} />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} height="5" borderRadius="sm" flexShrink={0} />
          ))}
        </Stack>
      );

    case 'stat':
      return (
        <Stack data-testid="block-skeleton" gap="sm" minHeight={minH}>
          <Skeleton height="3" width="24" borderRadius="sm" />
          <Skeleton height="8" width="32" borderRadius="md" />
        </Stack>
      );

    case 'text':
      return (
        <Stack data-testid="block-skeleton" gap="xs" width="100%" minHeight={minH}>
          <Skeleton height="4" borderRadius="sm" />
          <Skeleton height="4" borderRadius="sm" />
          <Skeleton height="4" width="60%" borderRadius="sm" />
        </Stack>
      );

    default:
      return (
        <Skeleton
          data-testid="block-skeleton"
          width="100%"
          minHeight={minH ?? '6'}
          borderRadius="md"
        />
      );
  }
}
