import { utcTicks } from 'd3-time';
import { getDateFormatter } from '@noemata/format/format_utils.ts';

const HOUR_MINUTE = getDateFormatter({ absolute: 'HH:mm' });
const DAY = getDateFormatter({ absolute: 'MMM dd' });
const DAY_HOUR_MINUTE = getDateFormatter({ absolute: "MMM dd '·' HH:mm" });

const DAY_MS = 24 * 60 * 60_000;

/**
 * Moment formatter for captions and cards, sized to the domain: clock time
 * within a day, day + clock time across days. Rendered through the shared
 * date formatter so it reads in the same zone as every other date.
 */
export function timelineTimeFormatter(spanMs: number): (t: number) => string {
  return spanMs > DAY_MS ? DAY_HOUR_MINUTE : HOUR_MINUTE;
}

export interface TimelineTick {
  t: number;
  label: string;
}

/**
 * Ticks on round moments inside the domain, via d3's UTC intervals — so wide
 * domains land on day/month/year boundaries rather than epoch multiples. A
 * tick on a UTC midnight labels the day; the rest read clock time.
 */
export function timelineTicks(
  domain: { start: number; end: number },
  targetCount: number,
): TimelineTick[] {
  if (domain.end - domain.start <= 0 || targetCount < 1) {
    return [];
  }
  return utcTicks(new Date(domain.start), new Date(domain.end), targetCount).map((date) => {
    const t = date.getTime();
    return { t, label: t % DAY_MS === 0 ? DAY(t) : HOUR_MINUTE(t) };
  });
}
