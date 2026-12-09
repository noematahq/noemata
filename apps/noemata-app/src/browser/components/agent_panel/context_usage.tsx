import { ProgressCircle, Text } from '@chakra-ui/react';
import { getNumberFormatter } from '@noemata/format/format_utils.ts';
import { Tooltip } from '../../ui/tooltip.tsx';
import type { AgentContextUsage } from './use_agent_session.ts';

/** Compact token counts (243_400 → "243.4K"), as the session transcript formats them. */
const formatTokens = getNumberFormatter({ compact: true, decimals: 1 });

/** Share of the context window from which the ring turns red. */
const HIGH_SHARE = 0.9;

/**
 * Shows the context size of the conversation: a ring filled to the share of
 * the context window, or the token count while the provider has not reported
 * the window.
 */
export function ContextUsage({ usage }: { usage: AgentContextUsage }) {
  const { contextTokens, contextWindow } = usage;
  const tokens = formatTokens(contextTokens);
  if (contextWindow === undefined) {
    return (
      <Tooltip content={`${tokens} tokens in context`}>
        <Text textStyle="caption" color="fg.muted" px="xs" aria-label="Context usage">
          {tokens}
        </Text>
      </Tooltip>
    );
  }
  const share = Math.min(1, contextTokens / contextWindow);
  const percent = Math.round(share * 100);
  return (
    <Tooltip
      content={`${tokens} of ${formatTokens(contextWindow)} tokens in context (${percent}%)`}
    >
      <ProgressCircle.Root
        value={share * 100}
        size="xs"
        colorPalette={share >= HIGH_SHARE ? 'red' : 'blue'}
        aria-label="Context usage"
      >
        {/* The recipe sizes the circle part; its smallest ring is 24px and the toolbar's icons are 16px. */}
        <ProgressCircle.Circle css={{ '--size': '{sizes.4}', '--thickness': '{sizes.0.5}' }}>
          <ProgressCircle.Track />
          <ProgressCircle.Range strokeLinecap="round" />
        </ProgressCircle.Circle>
      </ProgressCircle.Root>
    </Tooltip>
  );
}
