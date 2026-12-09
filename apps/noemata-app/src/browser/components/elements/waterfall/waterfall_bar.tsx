import { useCallback } from 'react';
import { Box, Text } from '@chakra-ui/react';
import type {
  WaterfallEvent,
  WaterfallEventSegment,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import { OPACITY_TRANSITION } from '../graph/graph_constants.ts';
import { stepsLength } from '../util/steps.ts';
import type { WaterfallRow } from './waterfall.ts';
import type { WaterfallColors } from './waterfall_color.ts';

/**
 * Bar height in 4px steps.
 */
const BAR_HEIGHT = stepsLength(3);
const BAR_TOP = `calc(50% - ${stepsLength(3 / 2)})`;
const MIN_BAR_WIDTH_PCT = 0.2;
/** Fraction of the row past which the duration label flips to the bar's inner edge. */
const LABEL_FLIP_PCT = 86;

export interface WaterfallBarProps {
  row: WaterfallRow;
  viewStart: number;
  viewEnd: number;
  /** Fill for the span's bar, resolved from its colour. */
  accentColor: string;
  /** Foreground for a duration label drawn *over* {@link accentColor}. */
  accentContrast: string;
  /** Whether the pointer is anywhere on this row — the bar brightens with it. */
  isHovered: boolean;
  /** Resolved colours for the whole waterfall; the phase fills resolve through it. */
  colors: WaterfallColors;
  onBarClick?: (event: WaterfallEvent) => void;
}

/**
 * The phases of a span as fractions of its bar, stacked from its start in the
 * order given. A phase of zero length is dropped, and the stack is cut at the
 * bar's end so rounding cannot push a phase past it.
 */
function segmentFractions(
  event: WaterfallEvent,
): Array<{ segment: WaterfallEventSegment; left: number; width: number }> {
  const total = event.duration;
  if (total <= 0 || !event.segments) {
    return [];
  }
  let offset = 0;
  return event.segments.map((segment) => {
    const left = offset / total;
    const width = Math.min(segment.duration / total, 1 - left);
    offset += segment.duration;
    return { segment, left, width: Math.max(width, 0) };
  });
}

/**
 * The timeline bar for one row: a slim span bar with a dashed queue lead-in
 * from the gutter and a trailing duration label. A span carrying
 * {@link WaterfallEvent.segments} draws its phases over that bar, so time that
 * no phase accounts for keeps the bar's own fill. Collapsed repetition groups render
 * each member as a mini-bar with dashed gap connectors instead.
 *
 * Every position here is a function of the viewport, which moves on each frame
 * of a pan or zoom, so the geometry goes through `style` — a Chakra style prop
 * would mint an Emotion class per distinct value, once per visible bar per
 * frame. Static tokens stay Chakra props on the same element.
 */
export function WaterfallBar({
  row,
  viewStart,
  viewEnd,
  accentColor,
  accentContrast,
  isHovered,
  colors,
  onBarClick,
}: WaterfallBarProps) {
  const handleClick = useCallback(() => {
    if (onBarClick) {
      onBarClick(row.event);
    }
  }, [onBarClick, row.event]);

  const viewSpan = viewEnd - viewStart;
  if (viewSpan <= 0) {
    return null;
  }

  if (row.kind === 'collapsed') {
    return (
      <Box position="relative" w="100%" h="100%" onClick={handleClick}>
        {row.events.map((event, i) => {
          const left = ((event.start - viewStart) / viewSpan) * 100;
          const width = ((event.end - event.start) / viewSpan) * 100;
          if (left + width < 0 || left > 100) {
            return null;
          }
          return (
            <Box
              key={i}
              position="absolute"
              top={BAR_TOP}
              h={BAR_HEIGHT}
              bg={accentColor}
              borderRadius="xs"
              style={{ left: `${left}%`, width: `${Math.max(width, MIN_BAR_WIDTH_PCT)}%` }}
            />
          );
        })}
        {row.gaps.map((gap, i) => {
          const left = ((gap.start - viewStart) / viewSpan) * 100;
          const width = ((gap.end - gap.start) / viewSpan) * 100;
          if (left + width < 0 || left > 100) {
            return null;
          }
          return (
            <Box
              key={`gap-${i}`}
              position="absolute"
              top="50%"
              h="1px"
              borderTopWidth="1px"
              borderTopStyle="dashed"
              borderTopColor="border.emphasized"
              style={{ left: `${left}%`, width: `${width}%` }}
            />
          );
        })}
      </Box>
    );
  }

  const event = row.event;
  const left = ((event.start - viewStart) / viewSpan) * 100;
  const width = ((event.end - event.start) / viewSpan) * 100;
  const barWidth = Math.max(width, MIN_BAR_WIDTH_PCT);
  const endPct = left + barWidth;
  const labelInside = endPct > LABEL_FLIP_PCT;
  const barOpacity = isHovered ? 1 : 0.85;
  const segments = segmentFractions(event);

  return (
    <Box position="relative" w="100%" h="100%" onClick={handleClick}>
      {/* Dashed queue lead-in from the gutter to the bar start. */}
      {left > MIN_BAR_WIDTH_PCT && (
        <Box
          position="absolute"
          left={0}
          top="50%"
          h="0"
          borderTopWidth="1px"
          borderTopStyle="dashed"
          borderColor="border.emphasized"
          opacity={0.5}
          pointerEvents="none"
          style={{ width: `${left}%` }}
        />
      )}

      <Box
        position="absolute"
        top={BAR_TOP}
        h={BAR_HEIGHT}
        bg={accentColor}
        borderRadius="xs"
        overflow="hidden"
        cursor="pointer"
        transition={OPACITY_TRANSITION}
        style={{ left: `${left}%`, width: `${barWidth}%`, opacity: barOpacity }}
      >
        {/* Phases of the span, over its own fill — see `segmentFractions`. */}
        {segments.map(({ segment, left: segmentLeft, width: segmentWidth }) => {
          if (segmentWidth <= 0) {
            return null;
          }
          const phase = colors.segment(segment.color);
          return (
            <Box
              key={segment.label}
              position="absolute"
              top={0}
              bottom={0}
              colorPalette={phase.palette}
              bg={phase.fill}
              style={{ left: `${segmentLeft * 100}%`, width: `${segmentWidth * 100}%` }}
            />
          );
        })}
      </Box>

      <Text
        as="span"
        position="absolute"
        top="50%"
        pr={labelInside ? 'xs' : undefined}
        fontSize="xs"
        fontFamily="mono"
        color={labelInside ? accentContrast : 'fg.muted'}
        whiteSpace="nowrap"
        pointerEvents="none"
        style={{
          left: `${endPct}%`,
          transform: labelInside ? 'translate(-100%, -50%)' : 'translate(4px, -50%)',
        }}
      >
        {formatDurationAuto(event.duration)}
      </Text>
    </Box>
  );
}
