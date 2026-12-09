import { Box, Grid, Text } from '@chakra-ui/react';
import { Fragment } from 'react';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import { CursorTooltip } from '../util/cursor_tooltip.tsx';
import { outlineRule } from '../../../ui/rule.ts';
import type { WaterfallRow } from './waterfall.ts';
import { formatWaterfallClock, resolveHeader } from './waterfall.ts';

export interface WaterfallTooltipPopoverProps {
  row: WaterfallRow;
  /** Cursor position in viewport (client) coordinates. */
  position: { x: number; y: number };
}

/**
 * Hover readout for one span, positioned at the cursor by {@link CursorTooltip}
 * — which portals it clear of the row's `overflow: hidden`, flips it away from
 * the viewport edges, and anchors through `style` so a pointer move doesn't
 * mint an Emotion class per pixel.
 *
 * It keeps its own card rather than the shared {@link ChartTooltip}: this is
 * the surface that reads a span's label and subtitle **in full**, and that
 * card truncates its rows to a fixed width.
 *
 * A span carrying phases (`segments`) lists each one's duration and share
 * under its total, indented beneath it. A phase of zero length is left out, so
 * hovering a query shows only the hops its time went to.
 */
export function WaterfallTooltipPopover({ row, position }: WaterfallTooltipPopoverProps) {
  const header = resolveHeader(row.event.header);
  const event = row.event;

  const content = event.tooltip ? (
    typeof event.tooltip === 'object' && 'label' in event.tooltip ? (
      event.tooltip.label
    ) : (
      event.tooltip
    )
  ) : (
    <>
      <Text fontWeight="semibold" mb="xs">
        {header.label}
      </Text>
      {header.subtitle && (
        <Text color="fg.muted" mb="xs">
          {header.subtitle}
        </Text>
      )}
      <Grid templateColumns="auto 1fr" rowGap="xs" columnGap="sm">
        <Text color="fg.subtle">Duration</Text>
        <Text>{formatDurationAuto(event.duration)}</Text>
        {event.segments
          ?.filter((segment) => segment.duration > 0)
          .map((segment) => (
            <Fragment key={segment.label}>
              <Text color="fg.subtle" pl="sm">
                {segment.label}
              </Text>
              <Text>
                {formatDurationAuto(segment.duration)}
                {event.duration > 0
                  ? ` (${Math.round((segment.duration / event.duration) * 100)}%)`
                  : ''}
              </Text>
            </Fragment>
          ))}
        <Text color="fg.subtle">Start</Text>
        <Text>{formatWaterfallClock(event.start)}</Text>
        <Text color="fg.subtle">End</Text>
        <Text>{formatWaterfallClock(event.end)}</Text>
      </Grid>
      {row.kind === 'collapsed' && (
        <Text mt="xs" color="fg.muted">
          {row.events.length} events collapsed
        </Text>
      )}
    </>
  );

  return (
    <CursorTooltip clientX={position.x} clientY={position.y}>
      <Box
        bg="bg.panel"
        {...outlineRule('border')}
        borderRadius="md"
        px="md"
        py="sm"
        fontSize="xs"
        fontFamily="mono"
        color="fg"
        maxW="320px"
        boxShadow="lg"
      >
        {content}
      </Box>
    </CursorTooltip>
  );
}
