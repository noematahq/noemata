import { memo, useMemo } from 'react';
import { Box, Text } from '@chakra-ui/react';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import { formatWaterfallClock } from './waterfall.ts';

export interface WaterfallAxisProps {
  viewStart: number;
  viewEnd: number;
  minStart: number;
  width: number;
  /** Hover crosshair x position (px relative to axis), `null` when not hovering */
  hoverX?: number | null;
}

interface Tick {
  position: number;
  absoluteLabel: string;
  relativeLabel: string;
}

function computeTicks(viewStart: number, viewEnd: number, minStart: number, count: number): Tick[] {
  const span = viewEnd - viewStart;
  if (span <= 0) return [];

  const ticks: Tick[] = [];
  const step = span / (count + 1);

  for (let i = 1; i <= count; i++) {
    const t = viewStart + step * i;
    const position = (t - viewStart) / span;
    ticks.push({
      position,
      absoluteLabel: formatWaterfallClock(t),
      relativeLabel: formatDurationAuto(t - minStart),
    });
  }

  return ticks;
}

export function WaterfallAxis({ viewStart, viewEnd, minStart, width, hoverX }: WaterfallAxisProps) {
  const tickCount = Math.max(2, Math.floor(width / 120));

  const ticks = useMemo(
    () => computeTicks(viewStart, viewEnd, minStart, tickCount),
    [viewStart, viewEnd, minStart, tickCount],
  );

  return (
    <Box
      position="relative"
      w="100%"
      h="36px"
      borderBottomWidth="1px"
      borderColor="border"
      fontSize="xs"
      fontFamily="mono"
      color="fg.muted"
      userSelect="none"
      flexShrink={0}
    >
      {/* Absolute timestamps (top) */}
      <Box position="absolute" top="2px" left={0} right={0} h="14px" color="fg">
        {ticks.map((tick, i) => (
          <Text
            as="span"
            key={i}
            position="absolute"
            left={`${tick.position * 100}%`}
            transform="translateX(-50%)"
            whiteSpace="nowrap"
          >
            {tick.absoluteLabel}
          </Text>
        ))}
      </Box>
      {/* Relative offsets (bottom) */}
      <Box position="absolute" top="18px" left={0} right={0} h="14px" color="fg.muted">
        {ticks.map((tick, i) => (
          <Text
            as="span"
            key={i}
            position="absolute"
            left={`${tick.position * 100}%`}
            transform="translateX(-50%)"
            whiteSpace="nowrap"
          >
            +{tick.relativeLabel}
          </Text>
        ))}
      </Box>
      {/* Tick lines */}
      {ticks.map((tick, i) => (
        <Box
          key={`line-${i}`}
          position="absolute"
          left={`${tick.position * 100}%`}
          top={0}
          bottom={0}
          w="1px"
          bg="border"
        />
      ))}

      {/* Hover crosshair on axis */}
      {hoverX !== null && hoverX !== undefined && (
        <Box
          position="absolute"
          left={`${hoverX}px`}
          top={0}
          bottom={0}
          w="1px"
          bg="border"
          pointerEvents="none"
          zIndex={1}
        />
      )}
    </Box>
  );
}

/**
 * Grid lines for the chart body at the same tick positions as the axis.
 * Rendered behind bars as vertical lines spanning the full row area.
 *
 * The tick positions are evenly spaced fractions of the width — `i/(count+1)`,
 * derived by cancelling `viewStart` out of `(t - viewStart)/span` — so unlike
 * the axis *labels*, the lines don't move when the viewport pans or zooms. That
 * makes this depend only on `width`: memoized, it re-renders once per resize
 * rather than once per row per drag frame (this sits inside every virtualized
 * row, so a viewport-dependent version repaints N identical copies each frame).
 */
export const WaterfallGridLines = memo(function WaterfallGridLines({ width }: { width: number }) {
  const tickCount = Math.max(2, Math.floor(width / 120));

  const positions = useMemo(
    () => Array.from({ length: tickCount }, (_, i) => (i + 1) / (tickCount + 1)),
    [tickCount],
  );

  return (
    <>
      {positions.map((position, i) => (
        <Box
          key={i}
          position="absolute"
          left={`${position * 100}%`}
          top={0}
          bottom={0}
          w="1px"
          bg="border"
          pointerEvents="none"
        />
      ))}
    </>
  );
});
