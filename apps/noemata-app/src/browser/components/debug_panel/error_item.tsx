import { Box, Collapsible, Icon, Stack, Text } from '@chakra-ui/react';
import { useState } from 'react';
import { LuCircleAlert } from 'react-icons/lu';
import type { RunError } from '@noemata/frames/shared/debug/frame_run_telemetry.ts';
import { CodeRenderer } from '../elements/code/code_renderer.tsx';
import { DisclosureTrigger, GuideLineContent } from './disclosure.tsx';

/**
 * One error as a flat disclosure row: its type and truncated message.
 * Expanding hangs the full message and stack trace off a guide line.
 */
export function ErrorItem({ error }: { error: RunError }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={(details) => setOpen(details.open)}>
      <DisclosureTrigger open={open}>
        <Icon size="sm" color="fg.error" flexShrink={0}>
          <LuCircleAlert />
        </Icon>
        <Text fontSize="sm" fontWeight="medium" color="fg.error" flexShrink={0}>
          {error.name}
        </Text>
        <Text fontSize="sm" color="fg.muted" truncate flexGrow={1}>
          {error.message}
        </Text>
      </DisclosureTrigger>
      <Collapsible.Content>
        <GuideLineContent>
          <Stack gap="sm">
            <Text fontSize="sm" fontFamily="mono" whiteSpace="pre-wrap" color="fg.error">
              {error.message}
            </Text>
            {error.stack ? (
              <Box overflow="hidden" maxH="64" overflowY="auto">
                <CodeRenderer code={error.stack} language="plaintext" />
              </Box>
            ) : null}
          </Stack>
        </GuideLineContent>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
