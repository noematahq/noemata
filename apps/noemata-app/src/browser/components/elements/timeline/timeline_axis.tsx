import { useMemo } from 'react';
import { Box, Text } from '@chakra-ui/react';
import { timelinePositionPct } from './use_timeline_hover.ts';
import { timelineTicks } from './timeline_time.ts';

/**
 * The time axis under a wide strip: round-moment ticks spaced off the rule.
 * Edge-hugging labels are dropped so nothing clips at the strip bounds.
 */
export function TimelineAxis({
  domain,
  width,
}: {
  domain: { start: number; end: number };
  width: number;
}) {
  const ticks = useMemo(() => {
    const targetCount = Math.max(2, Math.floor(width / 110));
    const margin = (28 / width) * 100;
    return timelineTicks(domain, targetCount).filter((tick) => {
      const pct = timelinePositionPct(domain, tick.t);
      return pct >= margin && pct <= 100 - margin;
    });
  }, [domain, width]);
  return (
    <Box position="relative" height="7" borderTopWidth="1px" borderColor="border">
      {ticks.map((tick) => (
        <Box
          key={tick.t}
          position="absolute"
          style={{ left: `${timelinePositionPct(domain, tick.t)}%` }}
          transform="translateX(-50%)"
          textAlign="center"
          paddingTop="xs"
        >
          <Box width="1px" height="3px" bg="border.emphasized" marginX="auto" />
          <Text fontSize="xs" color="fg.muted" marginTop="xs" whiteSpace="nowrap">
            {tick.label}
          </Text>
        </Box>
      ))}
    </Box>
  );
}
