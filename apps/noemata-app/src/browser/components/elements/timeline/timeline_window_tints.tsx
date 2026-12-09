import { Box } from '@chakra-ui/react';
import { timelineSeverityTint } from './timeline_severity.ts';
import type { TimelineWindowSpan } from './timeline_windows.ts';
import { timelinePositionPct } from './use_timeline_hover.ts';

/**
 * The tinted window spans over a wide strip, clamped to the domain. `band`
 * confines each tint to a horizontal band (the rail's rule); without it the
 * tint fills the strip's full height. An active span (its event hovered,
 * selected, or covered by a hovered caption) tints at `activePercent`; a
 * dimmed span fades.
 */
export function TimelineWindowTints({
  spans,
  domain,
  percent,
  activePercent = percent,
  active,
  dimmed,
  band,
}: {
  spans: readonly TimelineWindowSpan[];
  domain: { start: number; end: number };
  percent: number;
  activePercent?: number;
  /** `TimelineItem.index` of the events whose spans tint at `activePercent`. */
  active?: ReadonlySet<number>;
  /** `TimelineItem.index` of the events whose spans fade. */
  dimmed?: ReadonlySet<number>;
  band?: { top: number; height: number };
}) {
  return (
    <>
      {spans.map(({ item, start, end }) => {
        const left = Math.max(timelinePositionPct(domain, start), 0);
        const right = Math.min(timelinePositionPct(domain, end), 100);
        if (right <= left) {
          return null;
        }
        const tint = active?.has(item.index) === true ? activePercent : percent;
        return (
          <Box
            key={item.index}
            position="absolute"
            opacity={dimmed?.has(item.index) === true ? 0.4 : undefined}
            style={{
              left: `${left}%`,
              width: `${right - left}%`,
              background: timelineSeverityTint(item.severity, tint),
              ...(band === undefined
                ? { top: 0, bottom: 0 }
                : { top: band.top, height: band.height }),
            }}
          />
        );
      })}
    </>
  );
}
