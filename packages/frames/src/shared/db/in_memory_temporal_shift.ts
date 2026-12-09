import type { InMemoryExpression } from '@noemata/sql/plan/query_plan.ts';
import { InMemoryTemporalOverflowError } from './in_memory_temporal_overflow_error.ts';

type CalendarShift = Extract<
  InMemoryExpression<number>,
  { calendar_shift: unknown }
>['calendar_shift'];
const DAY = 86_400_000;

/** Preserve Decimal64 overflow checks when shifting a millisecond timestamp by a duration. */
export function shiftTemporalDuration(value: number, milliseconds: number): number {
  const sum = value + milliseconds;
  if (Number.isSafeInteger(value) && Number.isSafeInteger(sum)) {
    return sum;
  }
  const result = BigInt(value) + BigInt(milliseconds);
  if (result < -(1n << 63n) || result >= 1n << 63n) {
    throw new InMemoryTemporalOverflowError();
  }
  return Number(result);
}

/** Compile UTC calendar shifts with constant workspace and no row or timezone caches. */
export function compileCalendarShift(shift: CalendarShift): (value: number) => number {
  const { unit, amount, min_year: minYear, max_year: maxYear } = shift;
  const date = new Date(0);
  date.setUTCFullYear(minYear, 0, 1);
  const minimum = date.getTime();
  date.setUTCFullYear(maxYear, 11, 31);
  const maximum = date.getTime();
  const deltaLimit =
    unit === 'day'
      ? (maximum - minimum) / DAY
      : (maxYear - minYear + 1) * (unit === 'month' ? 12 : 1);
  const delta = Math.max(-deltaLimit, Math.min(deltaLimit, amount));
  // Match the dialect's calendar conversion window while preserving fractional seconds.
  const minInput = minimum - 2 * DAY;
  const maxInput = maximum + 3 * DAY - 1000;
  return (value) => {
    // ClickHouse shifts whole seconds truncated toward zero, then restores the signed remainder.
    const whole = Math.trunc(value / 1000) * 1000;
    const fractional = value - whole;
    const source = Math.max(minInput, Math.min(maxInput, whole));
    const dayStart = Math.floor(source / DAY) * DAY;
    const time = source - dayStart + fractional;
    if (unit === 'day') {
      const targetDay = Math.max(minimum / DAY, Math.min(maximum / DAY, dayStart / DAY + delta));
      return targetDay * DAY + time;
    }
    date.setTime(dayStart);
    const day = date.getUTCDate();
    let year = date.getUTCFullYear();
    let month = date.getUTCMonth();
    if (unit === 'year') {
      year = Math.max(minYear, Math.min(maxYear, year + delta));
    } else {
      const targetMonth = year * 12 + month + delta;
      if (targetMonth < minYear * 12) {
        return minimum + fractional;
      }
      if (targetMonth >= (maxYear + 1) * 12) {
        return maximum + DAY - 1000 + fractional;
      }
      year = Math.floor(targetMonth / 12);
      month = targetMonth - year * 12;
    }
    date.setUTCFullYear(year, month + 1, 0);
    const lastDay = date.getUTCDate();
    date.setUTCFullYear(year, month, Math.min(day, lastDay));
    return date.getTime() + time;
  };
}
