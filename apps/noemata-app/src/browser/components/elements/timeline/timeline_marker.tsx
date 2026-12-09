import { memo } from 'react';
import { Box } from '@chakra-ui/react';
import type {
  TimelineItem,
  TimelineSeverity,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { TIMELINE_SEVERITY_COLOR } from './timeline_severity.ts';
import { timelinePositionPct } from './use_timeline_hover.ts';

/**
 * The timeline's event marker: a bordered circle whose `bg` fill occludes
 * whatever runs behind it (the rail rule, a window tint). `dot` is the filled
 * variant the hover card uses for its severity swatch.
 */
export function TimelineMarker({
  severity,
  size = 11,
  variant = 'ring',
}: {
  severity: TimelineSeverity;
  size?: number;
  variant?: 'ring' | 'dot';
}) {
  const color = TIMELINE_SEVERITY_COLOR[severity];
  if (variant === 'dot') {
    return (
      <Box
        borderRadius="full"
        flexShrink={0}
        style={{ width: size, height: size, background: color }}
      />
    );
  }
  return (
    <Box
      borderRadius="full"
      flexShrink={0}
      bg="bg"
      style={{ width: size, height: size, border: `1.5px solid ${color}` }}
    />
  );
}

/**
 * An event's marker on a wide strip: positioned on the domain, presentational
 * (the strip container owns hovering), raised and enlarged while active
 * (hovered or selected), and faded while `dimmed` (outside a hovered chip's
 * group). Memoized so a hover change re-renders only the two
 * markers whose `active` flipped.
 */
export const TimelineLaneMarker = memo(function TimelineLaneMarker({
  item,
  domain,
  active,
  dimmed = false,
  top,
}: {
  item: TimelineItem;
  domain: { start: number; end: number };
  active: boolean;
  dimmed?: boolean;
  /** Marker centerline: px from the strip top, or a percentage. */
  top: number | string;
}) {
  return (
    <Box
      position="absolute"
      style={{
        left: `${timelinePositionPct(domain, item.t)}%`,
        top,
        zIndex: active ? 2 : undefined,
      }}
      transform="translate(-50%, -50%)"
      display="flex"
      pointerEvents="none"
      opacity={dimmed ? 0.3 : undefined}
    >
      <TimelineMarker severity={item.severity} size={active ? 14 : 11} />
    </Box>
  );
});
