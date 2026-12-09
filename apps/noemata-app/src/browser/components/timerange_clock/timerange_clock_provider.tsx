import { useState } from 'react';
import { createTimerangeClock } from '@noemata/frames/shared/blocks/runtime/timerange_clock.ts';
import { TimerangeClockContext } from './timerange_clock_context.ts';

/**
 * Provides one `TimerangeClock` to app components. Relative time ranges in
 * pages, notebook cells, and panels resolve against the same instant until a
 * time picker or its refresh button re-stamps the clock.
 */
export function TimerangeClockProvider({ children }: { children: React.ReactNode }) {
  const [clock] = useState(createTimerangeClock);
  return <TimerangeClockContext.Provider value={clock}>{children}</TimerangeClockContext.Provider>;
}
