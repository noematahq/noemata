import { HStack, Icon, Text } from '@chakra-ui/react';
import { LuCircleAlert } from 'react-icons/lu';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import type { RunQuery } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { querySourceLabel } from '@noemata/frames/shared/debug/run_telemetry_utils.ts';

export interface QueryItemProps {
  query: RunQuery;
  /** Epoch ms when the frame started loading — starts render relative to it. */
  loadStart: number;
  /** Whether an error on the owning inspectable points at this execution. Defaults to false. */
  errored?: boolean;
  /** Open the span-detail drawer for this query. */
  onSelect(query: RunQuery): void;
}

/**
 * One query execution as a flat, clickable row: the first source line (the
 * authored/uncompiled SQL), a status/cache hint, the start offset from frame
 * load, and the duration. Clicking opens the {@link SpanDetailDrawer} with the
 * compiled/executed SQL and the span's full metadata.
 */
export function QueryItem({ query, loadStart, errored = false, onSelect }: QueryItemProps) {
  const isError = errored || query.status === 'error';

  return (
    <HStack
      as="button"
      layerStyle="interactive"
      gap="sm"
      width="full"
      textAlign="start"
      paddingX="xs"
      paddingY="xs"
      onClick={() => onSelect(query)}
    >
      <Text fontFamily="mono" fontSize="sm" truncate flexGrow={1}>
        {querySourceLabel(query)}
      </Text>
      {query.status === 'cancelled' ? (
        <Text fontSize="xs" color="fg.muted" flexShrink={0}>
          cancelled
        </Text>
      ) : null}
      {query.cache ? (
        <Text fontSize="xs" color="fg.muted" flexShrink={0}>
          {query.cache}
        </Text>
      ) : null}
      {isError ? (
        <Icon size="sm" color="fg.error" flexShrink={0}>
          <LuCircleAlert />
        </Icon>
      ) : null}
      <Text fontSize="xs" color="fg.muted" minW="12" textAlign="end" flexShrink={0}>
        +{formatDurationAuto(query.start - loadStart)}
      </Text>
      <Text fontSize="xs" color="fg.muted" minW="12" textAlign="end" flexShrink={0}>
        {formatDurationAuto(query.end - query.start)}
      </Text>
    </HStack>
  );
}
