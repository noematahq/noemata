import type { WorkflowRunWindow } from '@noemata/frames/shared/workflows/runtime/run_window.ts';
import type {
  ResolvedWorkflowSchedule,
  WorkflowCalendar,
  WorkflowWeekday,
} from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import { isCalendarSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import {
  parseWorkflowDuration,
  parseWorkflowOffset,
} from '@noemata/frames-schema/workflows/workflow_duration.ts';
import { floorToGrid, nextGridBoundary } from '@noemata/std/timerange/time_grid.ts';
import { workflowRefFileId } from '../workflow_ref_file_id.ts';

export { parseWorkflowDuration };

/** The span of `phase: { spread: {} }`, unless the interval is shorter. */
export const DEFAULT_PHASE_SPREAD_MS = 15 * 60_000;

/** What one tick should do for a schedule: run these occurrences, then advance to the newest. */
export interface DuePlan {
  /**
   * Occurrences to dispatch, oldest first. The newest due occurrence always
   * runs; how many of the missed ones before it join is the catch-up
   * policy's call.
   */
  run: Date[];
  /** Advance the schedule state here whether or not the older ones ran. */
  advanceTo: Date | null;
}

/**
 * Milliseconds a workflow's runs are deferred past their occurrence, per
 * `schedule.phase`. A `spread` phase is derived from a hash of the workflow
 * reference, so every instance computes the same phase and one workflow's
 * runs stay evenly spaced across restarts. An omitted phase spreads interval
 * cadences and starts calendar cadences at their authored wall-clock time.
 */
export function schedulePhase(schedule: ResolvedWorkflowSchedule, ref: string): number {
  const interval =
    typeof schedule.every === 'string' ? parseWorkflowDuration(schedule.every) : null;
  const phase = schedule.phase ?? (interval === null ? { fixed: '0s' } : { spread: {} });
  if ('fixed' in phase) {
    return parseWorkflowOffset(phase.fixed);
  }
  const span =
    phase.spread.max !== undefined
      ? parseWorkflowDuration(phase.spread.max)
      : Math.min(interval ?? DEFAULT_PHASE_SPREAD_MS, DEFAULT_PHASE_SPREAD_MS);
  // 48 bits of the hash stay exact as a JavaScript number.
  return parseInt(workflowRefFileId(ref).slice(0, 12), 16) % span;
}

/** The instant an occurrence falls due: `occurrence + phase`. */
export function occurrenceDue(occurrence: Date, phaseMs: number): Date {
  return new Date(occurrence.getTime() + phaseMs);
}

/**
 * The occurrences a schedule owes at `now`, given the last one it advanced
 * past. Occurrence identity is deterministic across instances: interval
 * cadences align to epoch multiples, calendar cadences to the wall-clock
 * instants of {@link nextCalendarOccurrence}. For an `every` that validation
 * accepts (`dividesDay`), interval occurrences are also the bucket starts of a
 * ClickHouse `INTERVAL` of the same width. An occurrence is due at
 * {@link occurrenceDue}. The phase ({@link schedulePhase}) spreads workflows
 * with the same cadence over the interval without moving the occurrence or
 * its window. The window trails the occurrence by the delay
 * ({@link occurrenceWindow}), so late-arriving telemetry is inside it.
 *
 * The newest due occurrence always runs and the plan advances to it. Catch-up
 * decides how many of the occurrences missed between `lastOccurrence` and it
 * join: `latest` none, `backfill` the `limit` most recent ones
 * (older ones are forfeited), dispatched oldest first so each run seeds from
 * its predecessor's export. Enumeration walks back from the newest occurrence
 * and stops at `limit`, so a gap of any length is planned in one tick. With
 * `lastOccurrence: null` (a schedule never advanced), only the newest due
 * occurrence runs. The schedule does not replay earlier history.
 */
// TODO: Support operator-requested occurrence ranges outside scheduled catch-up.
export function dueOccurrences(options: {
  schedule: ResolvedWorkflowSchedule;
  /** From {@link schedulePhase}. */
  phaseMs: number;
  lastOccurrence: Date | null;
  now: Date;
}): DuePlan {
  const { schedule, phaseMs, lastOccurrence, now } = options;
  const horizon = new Date(now.getTime() - phaseMs);

  const newest = nextOccurrence(schedule, horizon, true);
  if (lastOccurrence !== null && newest.getTime() <= lastOccurrence.getTime()) {
    return { run: [], advanceTo: null };
  }
  const catchUp = schedule.catch_up ?? { latest: {} };
  const limit = lastOccurrence !== null && 'backfill' in catchUp ? catchUp.backfill.limit : 0;
  const missed: Date[] = [];
  let cursor = newest;
  while (missed.length < limit) {
    const previous = previousOccurrence(schedule, cursor);
    if (previous.getTime() <= lastOccurrence!.getTime()) {
      break;
    }
    missed.push(previous);
    cursor = previous;
  }
  missed.reverse();
  return { run: [...missed, newest], advanceTo: newest };
}

/** The newest occurrence strictly before `occurrence`. */
function previousOccurrence(schedule: ResolvedWorkflowSchedule, occurrence: Date): Date {
  return nextOccurrence(schedule, new Date(occurrence.getTime() - 1), true);
}

/**
 * Returns the first occurrence after `after`. When `backward` is set for a
 * schedule without recorded state, returns the newest occurrence at or before
 * `after`. This starts a fresh schedule at the present without replaying
 * history.
 */
export function nextOccurrence(
  schedule: ResolvedWorkflowSchedule,
  after: Date,
  backward = false,
): Date {
  if (!isCalendarSchedule(schedule)) {
    // Counted in milliseconds, so every interval steps evenly from the epoch.
    const interval = {
      value: parseWorkflowDuration(schedule.every),
      unit: 'milliseconds',
    } as const;
    return new Date(
      backward
        ? floorToGrid(after.getTime(), interval, 'UTC')
        : nextGridBoundary(after.getTime(), interval, 'UTC'),
    );
  }
  return backward
    ? previousCalendarOccurrence(schedule.every, schedule.timezone, after)
    : nextCalendarOccurrence(schedule.every, schedule.timezone, after);
}

/**
 * The evaluation window ends at the occurrence minus delay. Its width is the
 * explicit lookback, or the span since the previous occurrence when omitted.
 */
export function occurrenceWindow(
  schedule: ResolvedWorkflowSchedule,
  occurrence: Date,
): WorkflowRunWindow {
  const delayMs = schedule.delay ? parseWorkflowDuration(schedule.delay) : 0;
  const previous = previousOccurrence(schedule, occurrence);
  const from =
    schedule.window === undefined
      ? previous
      : new Date(occurrence.getTime() - parseWorkflowDuration(schedule.window));
  return {
    from: new Date(from.getTime() - delayMs).toISOString(),
    to: new Date(occurrence.getTime() - delayMs).toISOString(),
    interval_ms: occurrence.getTime() - previous.getTime(),
  };
}

/**
 * Shrink `window` so its span is at most one `interval_ms`. Used by online
 * validation checks that a query completes, not whether a detector fires
 * correctly. A burn-rate detector's 30d `schedule.window` is narrowed to one
 * cadence tick (for example, 5m) to bound the live ClickHouse scan.
 * Production readers of `WorkflowRunWindow` are unaffected. The clamp leaves
 * `to` and `interval_ms` unchanged and moves `from` later. Windows at or below
 * one interval pass through unchanged.
 */
export function clampWindowToInterval(window: WorkflowRunWindow): WorkflowRunWindow {
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  if (to - from <= window.interval_ms) {
    return window;
  }
  return { ...window, from: new Date(to - window.interval_ms).toISOString() };
}

/**
 * Wall-clock parts in a timezone. Uses the host's Intl data; the two DST
 * rules the schema pins are implemented here: a nonexistent time (spring
 * forward) resolves to the next valid instant, an ambiguous one (fall back)
 * to its first occurrence.
 */
function zonedTimeToUTC(
  parts: { year: number; month: number; day: number; hour: number; minute: number },
  timeZone: string,
): Date {
  const wallUTC = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  // A DST transition day has two offsets, each producing a candidate. Probe
  // the day before and after the target to find both sides of a transition.
  const offsets = new Set(
    [-86_400_000, 0, 86_400_000].map((delta) =>
      timeZoneOffset(new Date(wallUTC + delta), timeZone),
    ),
  );
  const candidates = [...offsets].map((offset) => new Date(wallUTC - offset));
  const valid = candidates.filter((candidate) => wallClockUTC(candidate, timeZone) === wallUTC);
  if (valid.length > 0) {
    // During fall back, both candidates show the wall time. The earlier
    // instant is the first occurrence, as the schema specifies.
    return new Date(Math.min(...valid.map((candidate) => candidate.getTime())));
  }
  // During spring forward, the wall time does not exist. Find the transition
  // point by locating the earliest instant whose wall clock has reached the
  // target. The candidates bracket that instant.
  let lo = Math.min(...candidates.map((candidate) => candidate.getTime()));
  let hi = Math.max(...candidates.map((candidate) => candidate.getTime()));
  while (hi - lo > 60_000) {
    const mid = Math.floor((lo + hi) / 2 / 60_000) * 60_000;
    if (wallClockUTC(new Date(mid), timeZone) >= wallUTC) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return new Date(hi);
}

/** Returns the UTC-parts timestamp shown by the zoned clock at `date`. */
function wallClockUTC(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function timeZoneOffset(date: Date, timeZone: string): number {
  return wallClockUTC(date, timeZone) - truncateToMinute(date).getTime();
}

function truncateToMinute(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const WEEKDAYS: WorkflowWeekday[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function zonedParts(date: Date, timeZone: string): ZonedParts {
  let formatter = partsFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hour12: false,
    });
    partsFormatters.set(timeZone, formatter);
  }
  const fields = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    // Intl renders midnight as "24" under hour12: false with 2-digit hours.
    hour: Number(fields.hour) % 24,
    minute: Number(fields.minute),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(fields.weekday),
  };
}

function parseTimeOfDay(at: string | undefined): { hour: number; minute: number } {
  const [hour, minute] = (at ?? '00:00').split(':').map(Number);
  return { hour, minute };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The calendar occurrence for a given local date, honoring month-day clamping. */
function occurrenceOnDay(
  calendar: WorkflowCalendar,
  timeZone: string,
  day: { year: number; month: number; day: number },
): Date | null {
  const at =
    'day' in calendar ? calendar.day.at : 'week' in calendar ? calendar.week.at : calendar.month.at;
  const { hour, minute } = parseTimeOfDay(at);

  if ('week' in calendar) {
    const target = calendar.week.on ?? 'monday';
    const probe = zonedTimeToUTC({ ...day, hour: 12, minute: 0 }, timeZone);
    if (WEEKDAYS[zonedParts(probe, timeZone).weekday] !== target) {
      return null;
    }
  }
  if ('month' in calendar) {
    const on = calendar.month.on ?? 1;
    // A day the month doesn't have clamps to its last day, so `31` means
    // "month's end" everywhere.
    const clamped = Math.min(on, daysInMonth(day.year, day.month));
    if (day.day !== clamped) {
      return null;
    }
  }
  return zonedTimeToUTC({ ...day, hour, minute }, timeZone);
}

function* localDays(
  start: Date,
  timeZone: string,
  direction: 1 | -1,
): Generator<{ year: number; month: number; day: number }> {
  // Walk the wall-clock date, not the instant: a 23-hour spring-forward day
  // stepped by 86,400,000 ms skips a local date entirely.
  let { year, month, day } = zonedParts(start, timeZone);
  for (let i = 0; i < 70; i++) {
    yield { year, month, day };
    const next = new Date(Date.UTC(year, month - 1, day + direction));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
}

function nextCalendarOccurrence(calendar: WorkflowCalendar, timeZone: string, after: Date): Date {
  for (const day of localDays(after, timeZone, 1)) {
    const occurrence = occurrenceOnDay(calendar, timeZone, day);
    if (occurrence && occurrence.getTime() > after.getTime()) {
      return occurrence;
    }
  }
  throw new Error('No calendar occurrence found within the search horizon');
}

function previousCalendarOccurrence(
  calendar: WorkflowCalendar,
  timeZone: string,
  atOrBefore: Date,
): Date {
  for (const day of localDays(atOrBefore, timeZone, -1)) {
    const occurrence = occurrenceOnDay(calendar, timeZone, day);
    if (occurrence && occurrence.getTime() <= atOrBefore.getTime()) {
      return occurrence;
    }
  }
  throw new Error('No calendar occurrence found within the search horizon');
}
