import { createContext } from 'react';
import type { TimerangeClock } from '@noemata/frames/shared/blocks/runtime/timerange_clock.ts';

/**
 * The shared clock used by app engines to resolve relative time bounds. The
 * context value is `null` outside `TimerangeClockProvider`.
 */
export const TimerangeClockContext = createContext<TimerangeClock | null>(null);
