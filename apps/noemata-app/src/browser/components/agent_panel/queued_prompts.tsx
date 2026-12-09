import { Box, Button, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { LuListEnd, LuX } from 'react-icons/lu';
import { IconButton } from '../../ui/icon_button.tsx';
import { Tooltip } from '../../ui/tooltip.tsx';
import {
  resolveTintedSurface,
  SURFACE_ACCENT_VAR,
  surfaceStyles,
} from '../elements/tinted_surface.ts';
import type { QueuedPrompt } from './use_agent_session.ts';

export interface QueuedPromptsProps {
  prompts: readonly QueuedPrompt[];
  /** Whether a turn runs that **Send now** can stop. */
  canSendNow: boolean;
  /** Stops the running turn so that the queued prompts start as the next turn. */
  onSendNow(): void;
  /** Removes a queued prompt before its turn starts. */
  onRemove(messageId: string): void;
}

/** The surface and border of `@block/banner` with the default color. */
const BANNER_STYLES = surfaceStyles(resolveTintedSurface('muted'), { border: true });

/** A rule along the top edge in the banner's border color, inset so the box stays on the grid. */
const ROW_RULE = { boxShadow: `inset 0 1px 0 0 var(${SURFACE_ACCENT_VAR})` };

/**
 * Lists the prompts that wait for the running turn to end, above the
 * composer, on a banner surface. They start together as the next turn. Each
 * row shows the prompt's first line and a button that removes the prompt from
 * the queue.
 */
export function QueuedPrompts({ prompts, canSendNow, onSendNow, onRemove }: QueuedPromptsProps) {
  if (prompts.length === 0) {
    return null;
  }
  return (
    <Stack gap="none" mb="xs" role="note" css={BANNER_STYLES}>
      <HStack justify="space-between" minH="7" px="sm">
        <HStack gap="xs" color="fg.muted" minW="0">
          <Icon as={LuListEnd} boxSize="3.5" flexShrink={0} />
          <Text textStyle="caption" truncate>
            {prompts.length === 1 ? '1 message' : `${prompts.length} messages`} queued until the
            turn ends
          </Text>
        </HStack>
        {canSendNow ? (
          <Tooltip content="Stop the running turn and send the queued messages">
            <Button size="xs" variant="subtle" flexShrink={0} onClick={onSendNow}>
              Send now
            </Button>
          </Tooltip>
        ) : null}
      </HStack>
      {prompts.map((prompt) => (
        <HStack key={prompt.messageId} gap="xs" minH="7" px="sm" css={ROW_RULE}>
          <Box flex="1" minW="0">
            <Text textStyle="caption" truncate>
              {prompt.text.split('\n', 1)[0]}
            </Text>
          </Box>
          <IconButton
            size="2xs"
            aria-label="Remove from the queue"
            flexShrink={0}
            onClick={() => onRemove(prompt.messageId)}
          >
            <LuX />
          </IconButton>
        </HStack>
      ))}
    </Stack>
  );
}
