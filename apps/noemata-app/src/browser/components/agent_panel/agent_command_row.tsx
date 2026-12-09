import { Box, HStack, Stack, Text } from '@chakra-ui/react';
import { useProseSize } from '../elements/session/prose_size_context.ts';
import { SessionImage } from '../elements/session/session_image.tsx';
import { ToolStatus } from '../elements/session/tool_status.tsx';
import { agentCommandName } from './agent_command_name.ts';
import type { AgentCommandItem } from './agent_session_items.ts';

/**
 * A `noemata` command's name, exit status, run time, and optional image. The
 * full command line is the name's tooltip.
 */
export function AgentCommandRow({ item }: { item: AgentCommandItem }) {
  const proseSize = useProseSize();
  return (
    <Stack gap="xs">
      <HStack gap="sm" px="2xs" py="xs">
        {/* Takes the place of a tool row's chevron, so the labels line up. */}
        <Box boxSize="3" flexShrink="0" aria-hidden />
        <Text
          fontSize={proseSize}
          color="fg.muted"
          flex="1"
          minW="0"
          truncate
          title={['noemata', ...item.argv].join(' ')}
        >
          {agentCommandName(item.argv)}
        </Text>
        {item.exitCode !== null && item.exitCode !== 0 ? (
          <Text flexShrink="0" textStyle="caption" color="fg.error" fontWeight="medium">
            exit {item.exitCode}
          </Text>
        ) : (
          <ToolStatus error={false} durationMs={item.durationMs ?? undefined} />
        )}
      </HStack>
      {item.image ? <SessionImage src={item.image.src} name={item.image.name} /> : null}
    </Stack>
  );
}
