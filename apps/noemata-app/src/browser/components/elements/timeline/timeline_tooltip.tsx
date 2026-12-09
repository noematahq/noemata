import { Box, Portal } from '@chakra-ui/react';
import type { CSSProperties } from 'react';
import type {
  TimelineItem,
  TimelineLabel,
  TimelineSeverity,
} from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { formatDurationAuto } from '@noemata/format/format_utils.ts';
import { ChartTooltip, type ChartTooltipRow } from '../util/chart_tooltip.tsx';
import { TIMELINE_SEVERITY_COLOR } from './timeline_severity.ts';

/** Vertical gap between the anchor and the tooltip. */
const ANCHOR_GAP = 8;
/** Approx tooltip height; used to decide whether the anchor has room above. */
const TOOLTIP_HEIGHT_GUESS = 80;

/**
 * The rail's hover tooltip: the shared {@link ChartTooltip} anchored to an
 * event's (or caption's) marker rectangle in client (viewport) space. Portals out of the
 * strip so an `overflow: hidden` panel never clips it. Defaults above the
 * marker; flips below when the marker is near the top of the viewport.
 */
export function TimelineTooltip({
  anchor,
  target,
  formatTime,
}: {
  anchor: { left: number; right: number; top: number; bottom: number };
  target: TimelineItem | TimelineLabel;
  formatTime: (t: number) => string;
}) {
  const roomAbove = anchor.top;
  const flipBelow = roomAbove < TOOLTIP_HEIGHT_GUESS + ANCHOR_GAP;
  const cx = (anchor.left + anchor.right) / 2;

  const style: CSSProperties = {
    position: 'fixed',
    left: `${cx}px`,
    transform: 'translateX(-50%)',
    ...(flipBelow
      ? { top: `${anchor.bottom + ANCHOR_GAP}px` }
      : { bottom: `${window.innerHeight - anchor.top + ANCHOR_GAP}px` }),
  };

  return (
    <Portal>
      <Box style={style} pointerEvents="none" zIndex={1500}>
        {'events' in target ? (
          <ChartTooltip rows={buildLabelTooltipRows(target, formatTime)} />
        ) : (
          <ChartTooltip rows={buildTooltipRows(target, formatTime)} footer={target.detail} />
        )}
      </Box>
    </Portal>
  );
}

/** Rows for one event: label (severity swatch), time (start, end, and duration for a window), before → after. `detail` renders as the footer paragraph so a long body wraps within the tooltip's max width instead of stretching the row. */
function buildTooltipRows(
  item: TimelineItem,
  formatTime: (t: number) => string,
): ChartTooltipRow[] {
  const rows: ChartTooltipRow[] = [
    {
      key: item.label,
      value: '',
      color: severityColor(item.severity),
      emphasized: true,
    },
  ];
  if (item.window === undefined) {
    rows.push({ key: 'Time', value: formatTime(item.t) });
  } else {
    const { end } = item.window;
    rows.push({ key: 'Start', value: formatTime(item.t) });
    rows.push({ key: 'End', value: end === null ? 'ongoing' : formatTime(end) });
    if (end !== null) {
      rows.push({ key: 'Duration', value: formatDurationAuto(end - item.t) });
    }
  }
  if (item.before !== undefined && item.after !== undefined) {
    rows.push({ key: 'Was', value: item.before, muted: true });
    rows.push({ key: 'Now', value: item.after });
  }
  return rows;
}

/** Rows for a caption: its text (severity swatch), how many events it stands for, and its time. */
function buildLabelTooltipRows(
  label: TimelineLabel,
  formatTime: (t: number) => string,
): ChartTooltipRow[] {
  const count = label.count ?? label.events.length;
  return [
    { key: label.text, value: '', color: severityColor(label.severity), emphasized: true },
    ...(count > 1 ? [{ key: 'Events', value: String(count) }] : []),
    { key: 'Time', value: formatTime(label.t) },
  ];
}

function severityColor(severity: TimelineSeverity): string {
  return TIMELINE_SEVERITY_COLOR[severity];
}
