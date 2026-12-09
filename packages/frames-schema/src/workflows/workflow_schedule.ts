import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Timezone } from '@noemata/std/timerange/timerange_types.ts';
import { workflowsDocument } from '../schema_documents.ts';
import type { WorkflowDuration, WorkflowOffset } from './workflow_duration.ts';
import { workflowDurationSchema, workflowOffsetSchema } from './workflow_duration.ts';

/**
 * What to do with occurrences missed while the scheduler was stopped. Options:
 * - `latest` — run only the newest due occurrence against its own window. The
 *   default policy.
 * - `backfill` — also run the `limit` most recent missed occurrences, each
 *   against its own window, oldest first. Older due occurrences beyond the
 *   limit are skipped.
 */
type WorkflowCatchUp = { latest: {} } | { backfill: { limit: number } };

const workflowCatchUpSchema = ts.exact<WorkflowCatchUp>()(
  workflowsDocument.def(
    'WorkflowCatchUp',
    ts.taggedUnion([
      ts.robject({ latest: ts.object({}, { additionalProperties: false }) }),
      ts.robject({
        backfill: ts.robject({ limit: ts.number({ minimum: 1 }) }, { additionalProperties: false }),
      }),
    ]),
  ),
);

/**
 * When a run starts after its occurrence. The occurrence and its window stay
 * the same.
 *
 * - `fixed` — start every run this offset after its occurrence. `0s` starts
 *   runs at the occurrence.
 * - `spread` — start each run at an offset derived from a hash of the
 *   workflow reference, in `[0, max)`. `max` defaults to the interval or
 *   15 minutes, whichever is shorter.
 *
 * Defaults to `spread` for interval cadences and `fixed: "0s"` for calendar
 * cadences.
 */
type WorkflowPhase = { fixed: WorkflowOffset } | { spread: { max?: WorkflowDuration } };

const workflowPhaseSchema = ts.exact<WorkflowPhase>()(
  workflowsDocument.def(
    'WorkflowPhase',
    ts.taggedUnion([
      ts.robject({ fixed: workflowOffsetSchema }),
      ts.robject({
        spread: ts.object({ max: workflowDurationSchema }, { additionalProperties: false }),
      }),
    ]),
  ),
);

/** Time of day, 24-hour `HH:MM`. */
type WorkflowTimeOfDay = string;

const workflowTimeOfDaySchema: Schema<WorkflowTimeOfDay> = workflowsDocument.def(
  'WorkflowTimeOfDay',
  ts.string({
    pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$',
    description: 'Time of day, 24-hour "HH:MM", e.g. "07:00".',
  }),
);

export type WorkflowWeekday =
  'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';

/**
 * A calendar cadence. For example, `{ week: { on: "monday", at: "07:00" } }`
 * runs every Monday at 07:00. Options:
 * - `day` — daily; `at` defaults to `00:00`.
 * - `week` — weekly; `on` defaults to `monday`, `at` to `00:00`.
 * - `month` — monthly; `on` is the day of the month and defaults to `1`. If a
 *   month lacks that day, the schedule uses the month's last day. `at` defaults
 *   to `00:00`.
 *
 * Resolved in {@link WorkflowSchedule.timezone}. Across a DST transition, an
 * `at` that doesn't exist that day resolves to the next valid instant, and an
 * ambiguous one to its first occurrence.
 */
export type WorkflowCalendar =
  | { day: { at?: WorkflowTimeOfDay } }
  | { week: { on?: WorkflowWeekday; at?: WorkflowTimeOfDay } }
  | { month: { on?: number; at?: WorkflowTimeOfDay } };

const workflowCalendarSchema = ts.exact<WorkflowCalendar>()(
  workflowsDocument.def(
    'WorkflowCalendar',
    ts.taggedUnion([
      ts.robject({
        day: ts.object({ at: workflowTimeOfDaySchema }, { additionalProperties: false }),
      }),
      ts.robject({
        week: ts.object(
          {
            on: ts.string([
              'monday',
              'tuesday',
              'wednesday',
              'thursday',
              'friday',
              'saturday',
              'sunday',
            ]),
            at: workflowTimeOfDaySchema,
          },
          { additionalProperties: false },
        ),
      }),
      ts.robject({
        month: ts.object(
          {
            on: ts.number({ minimum: 1, maximum: 31 }),
            at: workflowTimeOfDaySchema,
          },
          { additionalProperties: false },
        ),
      }),
    ]),
  ),
);

export interface WorkflowSchedule {
  /**
   * Evaluation cadence: an interval (`"5m"` — one occurrence per interval) or
   * a calendar cadence (`{ week: { on: "monday", at: "07:00" } }`).
   */
  every: WorkflowDuration | WorkflowCalendar;
  /** Evaluation lookback; omitted uses the time since the previous occurrence. */
  window?: WorkflowDuration;
  /**
   * How far the evaluation window trails the occurrence time, so late-arriving
   * telemetry is inside it. Defaults to no delay.
   */
  delay?: WorkflowDuration;
  /** Policy for occurrences missed while offline. Defaults to `latest`. */
  catch_up?: WorkflowCatchUp;
  /** Delay between an occurrence and the start of its run. See {@link WorkflowPhase} for the default. */
  phase?: WorkflowPhase;
  /**
   * IANA timezone (`"Europe/Amsterdam"`) that calendar cadences resolve in.
   * Defaults to `"UTC"`, the timezone Noemata queries align buckets to.
   * Irrelevant for interval cadences.
   */
  timezone?: string;
}

/** The timezone calendar cadences resolve in when `schedule.timezone` is omitted. */
export const DEFAULT_WORKFLOW_TIMEZONE: Timezone = 'UTC';

/** A resolved schedule with an interval cadence, which has no timezone. */
export interface ResolvedIntervalSchedule extends Omit<WorkflowSchedule, 'every' | 'timezone'> {
  every: WorkflowDuration;
}

/** A resolved schedule with a calendar cadence and the timezone it resolves in. */
export interface ResolvedCalendarSchedule extends Omit<WorkflowSchedule, 'every' | 'timezone'> {
  every: WorkflowCalendar;
  timezone: string;
}

/** A {@link WorkflowSchedule} as a {@link WorkflowDefinition} carries it. */
export type ResolvedWorkflowSchedule = ResolvedIntervalSchedule | ResolvedCalendarSchedule;

/** Whether a resolved schedule has a calendar cadence. */
export function isCalendarSchedule(
  schedule: ResolvedWorkflowSchedule,
): schedule is ResolvedCalendarSchedule {
  return typeof schedule.every !== 'string';
}

/**
 * Resolve an authored schedule: a calendar cadence gets
 * {@link DEFAULT_WORKFLOW_TIMEZONE} when `timezone` is omitted, and an interval
 * cadence drops `timezone`.
 */
export function resolveWorkflowSchedule(
  schedule: false | WorkflowSchedule,
): false | ResolvedWorkflowSchedule {
  if (schedule === false) {
    return false;
  }
  const { every, timezone, ...rest } = schedule;
  if (typeof every === 'string') {
    return { ...rest, every };
  }
  return { ...rest, every, timezone: timezone ?? DEFAULT_WORKFLOW_TIMEZONE };
}

export const workflowScheduleSchema = ts.exact<WorkflowSchedule>()(
  workflowsDocument.def(
    'WorkflowSchedule',
    ts.object(
      {
        every: ts.oneOf([workflowDurationSchema, workflowCalendarSchema]),
        window: workflowDurationSchema,
        delay: workflowDurationSchema,
        catch_up: workflowCatchUpSchema,
        phase: workflowPhaseSchema,
        timezone: ts.string(),
      },
      { required: ['every'], additionalProperties: false },
    ),
  ),
);
