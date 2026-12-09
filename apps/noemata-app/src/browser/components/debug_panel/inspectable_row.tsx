import { HStack, Stack, Text } from '@chakra-ui/react';
import type { KeyboardEvent } from 'react';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import type { RunInspectable } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { totalQueryDurationMs } from '@noemata/frames/shared/debug/run_telemetry_utils.ts';
import { useSetHighlightedNode } from '../../highlight/node_highlight.ts';

export interface InspectableRowProps {
  node: RunInspectable;
  /** Alternating-row tint, driven by the list's render index. */
  zebra: boolean;
  onSelect(id: string): void;
}

/**
 * One inspectable in the flat ledger: an interactive row with a red accent
 * rail when errored, the node id, and a right-aligned stat column — total
 * query time over a query/error count caption.
 */
export function InspectableRow({ node, zebra, onSelect }: InspectableRowProps) {
  const setHighlightedNode = useSetHighlightedNode();
  const select = () => onSelect(node.id);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select();
    }
  };

  const totalMs = totalQueryDurationMs(node.queries);

  return (
    <HStack
      role="button"
      tabIndex={0}
      layerStyle="interactive"
      bg={zebra ? 'bg.subtle' : undefined}
      borderLeftWidth="2px"
      borderLeftColor={node.errors.length > 0 ? 'fg.error' : 'transparent'}
      paddingX="xl"
      paddingY="sm"
      gap="md"
      onClick={select}
      onKeyDown={onKeyDown}
      onMouseEnter={() => setHighlightedNode(node.id)}
      onMouseLeave={() => setHighlightedNode(null)}
    >
      <Text fontFamily="mono" fontSize="sm" truncate flexGrow={1}>
        {node.id}
      </Text>
      <Stack gap="none" flexShrink={0} alignItems="flex-end">
        <Text fontSize="sm" fontWeight="medium">
          {totalMs > 0 ? formatDurationAuto(totalMs) : '—'}
        </Text>
        <HStack gap="xs">
          <Text fontSize="xs" color="fg.subtle">
            {node.queries.length} {node.queries.length === 1 ? 'query' : 'queries'}
          </Text>
          {node.errors.length > 0 ? (
            <Text fontSize="xs" color="fg.error">
              · {node.errors.length} {node.errors.length === 1 ? 'error' : 'errors'}
            </Text>
          ) : null}
        </HStack>
      </Stack>
    </HStack>
  );
}
