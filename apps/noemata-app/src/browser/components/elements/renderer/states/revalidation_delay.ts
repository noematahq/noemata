import { useEffect, useState } from 'react';

/**
 * How long a refetch must stay in flight before a block calls it out. Queries
 * that resolve faster show (and block) nothing at all, so a quick sort / page /
 * timerange change leaves every panel untouched.
 *
 * A *failure* deliberately waits for nothing — an error is terminal rather than
 * transient, and there is nothing to gain by withholding it.
 */
export const REVALIDATION_DELAY_MS = 200;

/**
 * Whether a refetch has been in flight long enough to be worth showing.
 *
 * Gate the **decision to render** the whole revalidation affordance on this,
 * not the scrim's own paint: the scrim needs a positioned box to sit in, and
 * mounting that box is itself a layout event. A box that goes up ahead of the
 * scrim resizes the block with nothing on screen to explain it.
 */
export function useRevalidationDelay(active: boolean): boolean {
  const [elapsed, setElapsed] = useState(false);
  const [previous, setPrevious] = useState(active);

  // Reset as an activation starts, during render — React re-runs the component
  // before touching the DOM, so a new refetch can never inherit the previous
  // one's elapsed timer and skip its own delay.
  if (previous !== active) {
    setPrevious(active);
    setElapsed(false);
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setTimeout(() => setElapsed(true), REVALIDATION_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active]);

  return active && elapsed;
}
