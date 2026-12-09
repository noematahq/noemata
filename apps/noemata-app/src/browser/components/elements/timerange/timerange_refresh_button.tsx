import { useCallback, useEffect, useState } from 'react';
import { LuRefreshCw } from 'react-icons/lu';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  STALE_TIMERANGE_THRESHOLD_MS,
  isTimerangeStale,
  tracksNow,
} from '@noemata/std/timerange/timerange_utils.ts';
import { AttachedIconButton } from '../../../ui/attached_controls.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';

interface TimerangeRefreshButtonProps {
  /** The currently applied range — its materialized `end` drives staleness. */
  timerange: Timerange;
  /** Re-materialize the range against a fresh "now" and re-run the query. */
  onRefresh: () => void;
  /**
   * Whether the picker popover is open. While open the button leaves the tab
   * order so Tab moves from the trigger into the popover, not sideways to here.
   */
  open: boolean;
}

/**
 * Sits beside the timerange trigger. Clicking always re-runs the query; the
 * button additionally "lights up" (the app's success color) when the range
 * tracks "now" and its frozen upper bound has fallen more than
 * {@link STALE_TIMERANGE_THRESHOLD_MS} behind the wall clock — the cue that the
 * view is showing a window that has stopped tracking the present.
 *
 * Staleness flips via a single timer armed for the exact moment the threshold
 * is crossed (re-armed whenever the range changes), so there is no polling. The
 * whole button retints from a single `colorPalette` — the `outline` variant
 * derives its border, text, and hover from it.
 */
export function TimerangeRefreshButton({
  timerange,
  onRefresh,
  open,
}: TimerangeRefreshButtonProps) {
  // `stale` is derived from the range and a `now` the timer advances — rather
  // than set imperatively — so the effect never calls setState synchronously.
  const [now, setNow] = useState(() => Date.now());
  const stale = isTimerangeStale(timerange, now);

  // Each click bumps the icon a further turn; the transition animates the spin,
  // and the reduced-motion guard collapses it for users who opt out.
  const [turns, setTurns] = useState(0);

  useEffect(() => {
    if (stale || !tracksNow(timerange, now)) {
      return;
    }
    // Advance `now` just past the moment the range crosses the threshold, so
    // `stale` re-derives to true then (and only then). No polling.
    const delay = timerange.end + STALE_TIMERANGE_THRESHOLD_MS - now + 50;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [timerange, now, stale]);

  const handleClick = useCallback(() => {
    setTurns((prev) => prev + 1);
    onRefresh();
  }, [onRefresh]);

  return (
    <Tooltip
      openDelay={300}
      content={stale ? 'Showing data behind “now” — refresh to catch up' : 'Refresh'}
    >
      <AttachedIconButton
        aria-label="Refresh time range"
        size="sm"
        colorPalette={stale ? 'green' : 'gray'}
        tabIndex={open ? -1 : undefined}
        // While the picker is open the group's border takes the popover's
        // outline color, so the trigger and popover read as one frame.
        borderColor={open ? 'border.emphasized' : undefined}
        onClick={handleClick}
        css={{
          '& svg': {
            boxSize: '4',
            transition:
              'transform var(--chakra-durations-slower, 400ms) var(--chakra-easings-ease-out)',
            transform: `rotate(${turns}turn)`,
          },
        }}
      >
        <LuRefreshCw />
      </AttachedIconButton>
    </Tooltip>
  );
}
