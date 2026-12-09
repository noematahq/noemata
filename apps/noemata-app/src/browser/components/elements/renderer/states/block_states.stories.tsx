import { Box, HStack, Stack, Text } from '@chakra-ui/react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { BlockSkeleton, type BlockSkeletonVariant } from './block_skeleton.tsx';
import { BlockEmptyState } from './block_empty_state.tsx';
import { BlockErrorState } from './block_error_state.tsx';
import { BlockErrorOverlay } from './block_error_overlay.tsx';
import { BlockLoadingOverlay } from './block_loading_overlay.tsx';
import { StaleFrame } from './stale_frame.tsx';

/**
 * Gallery of the shared block-state primitives the renderer composes for the
 * stale-first lifecycle. The runtime-driven counterparts (a real engine
 * suspending / erroring, and the loading→resolved / resolved→error transitions
 * per block) live in `@renderer/states` and each block's own stories.
 */
const meta = preview.meta({
  title: '@renderer/block states',
  component: BlockSkeleton,
  parameters: { layout: 'padded' },
});

const SKELETON_VARIANTS: BlockSkeletonVariant[] = ['block', 'chart', 'table', 'stat', 'text'];

/** Stand-in for resolved block content, so the stale-overlay stories have something to sit over. */
function SampleChart({ label }: { label: string }) {
  return (
    <Box
      width="320px"
      height="200px"
      bg="bg.subtle"
      borderWidth="1px"
      borderColor="border"
      borderRadius="md"
      display="flex"
      alignItems="center"
      justifyContent="center"
    >
      <Text textStyle="caption">{label}</Text>
    </Box>
  );
}

export const Skeletons = meta.story({
  name: 'Skeletons (first load)',
  render: () => (
    <HStack gap="lg" align="flex-start">
      {SKELETON_VARIANTS.map((variant) => (
        <Stack key={variant} gap="sm" width="180px">
          <Text textStyle="label">{variant}</Text>
          <BlockSkeleton variant={variant} />
        </Stack>
      ))}
    </HStack>
  ),
});

export const Empty = meta.story({
  name: 'Empty state',
  render: () => (
    <HStack gap="lg" align="stretch">
      <Box width="240px" height="160px" borderWidth="1px" borderColor="border" borderRadius="md">
        <BlockEmptyState />
      </Box>
      <Box width="240px" height="160px" borderWidth="1px" borderColor="border" borderRadius="md">
        <BlockEmptyState label="No rows match this query" />
      </Box>
    </HStack>
  ),
});

export const LoadingOverStale = meta.story({
  name: 'Loading overlay over stale content (refetch)',
  render: () => (
    <StaleFrame overlay={<BlockLoadingOverlay />}>
      <SampleChart label="Previous data — revalidating…" />
    </StaleFrame>
  ),
});

export const ErrorOverStale = meta.story({
  name: 'Error overlay over stale content (refetch failure)',
  render: () => (
    <StaleFrame
      overlay={
        <BlockErrorOverlay message="Query failed: connection reset by peer while reading from ClickHouse at clickhouse-prod-7:9000 — the message is long on purpose to exercise truncation" />
      }
    >
      <SampleChart label="Previous data — last update failed" />
    </StaleFrame>
  ),
});

export const ErrorState = meta.story({
  name: 'Error state (first-load failure)',
  render: () => (
    <Box width="360px">
      <BlockErrorState type="@block/plot" message="Query failed: Unknown table 'spans'" />
    </Box>
  ),
});

const LONG_MESSAGE =
  "Code: 60. DB::Exception: Unknown table expression identifier 'default.otel_traces_rollup_1m' in scope SELECT toStartOfInterval(Timestamp, toIntervalMinute(1)) AS t, ServiceName, count() FROM default.otel_traces_rollup_1m WHERE Timestamp >= now() - toIntervalHour(6) GROUP BY t, ServiceName ORDER BY t ASC. (UNKNOWN_TABLE) (version 26.7.2.11 (official build))";

export const ErrorStateLongMessage = meta.story({
  name: 'Error state with a long message (truncated)',
  render: () => (
    <HStack gap="lg" align="flex-start">
      <Box width="360px">
        <BlockErrorState type="@block/plot" message={LONG_MESSAGE} />
      </Box>
      <Box width="240px" height="96px">
        <BlockErrorState type="@block/stat" message={LONG_MESSAGE} />
      </Box>
    </HStack>
  ),
});

export const ErrorOverStaleSmall = meta.story({
  name: 'Error overlay on short and narrow blocks (truncated)',
  render: () => (
    <HStack gap="lg" align="flex-start">
      {[
        { width: '320px', height: '200px' },
        { width: '240px', height: '96px' },
        { width: '160px', height: '64px' },
      ].map((size) => (
        <Box key={size.height} position="relative" {...size}>
          <Box width="100%" height="100%" bg="bg.subtle" borderWidth="1px" borderColor="border" />
          <BlockErrorOverlay message={LONG_MESSAGE} />
        </Box>
      ))}
    </HStack>
  ),
});
