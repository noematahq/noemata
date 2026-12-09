import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedWorkflowSchedule } from '@noemata/frames-schema/workflows/workflow_schedule.ts';
import {
  clampWindowToInterval,
  dueOccurrences,
  DEFAULT_PHASE_SPREAD_MS,
  nextOccurrence,
  occurrenceDue,
  occurrenceWindow,
  parseWorkflowDuration,
  schedulePhase,
} from './schedule_math.ts';

const AMS = 'Europe/Amsterdam';

describe('parseWorkflowDuration', () => {
  it('parses every unit', () => {
    expect(['500ms', '30s', '5m', '2h', '7d'].map(parseWorkflowDuration)).toEqual([
      500, 30_000, 300_000, 7_200_000, 604_800_000,
    ]);
  });
});

describe('interval occurrences', () => {
  const schedule: ResolvedWorkflowSchedule = { every: '5m' };

  it('aligns to epoch multiples, so instances agree on identity', () => {
    const next = nextOccurrence(schedule, new Date('2026-08-20T12:03:20Z'));
    expect(next.toISOString()).toBe('2026-08-20T12:05:00.000Z');
  });

  it('runs each new occurrence once in steady state', () => {
    const plan = dueOccurrences({
      schedule,
      phaseMs: 0,
      lastOccurrence: new Date('2026-08-20T12:00:00Z'),
      now: new Date('2026-08-20T12:05:01Z'),
    });
    expect(plan.run.map((d) => d.toISOString())).toEqual(['2026-08-20T12:05:00.000Z']);
    expect(plan.advanceTo?.toISOString()).toBe('2026-08-20T12:05:00.000Z');
  });

  it('is due at the occurrence whatever the delay, which shifts only the window', () => {
    const delayed: ResolvedWorkflowSchedule = { every: '5m', delay: '30s' };
    const plan = (now: string) =>
      dueOccurrences({
        schedule: delayed,
        phaseMs: 0,
        lastOccurrence: new Date('2026-08-20T12:00:00Z'),
        now: new Date(now),
      }).run.map((d) => d.toISOString());
    expect(plan('2026-08-20T12:04:59Z')).toEqual([]);
    expect(plan('2026-08-20T12:05:00Z')).toEqual(['2026-08-20T12:05:00.000Z']);
  });

  it('latest runs only the newest after a gap; backfill adds the most recent missed ones', () => {
    const gap = {
      lastOccurrence: new Date('2026-08-20T11:00:00Z'),
      now: new Date('2026-08-20T11:20:01Z'),
    };
    const latest = dueOccurrences({
      schedule: { every: '5m', catch_up: { latest: {} } },
      phaseMs: 0,
      ...gap,
    });
    expect(latest.run.map((d) => d.toISOString())).toEqual(['2026-08-20T11:20:00.000Z']);
    const backfill = dueOccurrences({
      schedule: { every: '5m', catch_up: { backfill: { limit: 2 } } },
      phaseMs: 0,
      ...gap,
    });
    expect(backfill.run.map((d) => d.toISOString())).toEqual([
      '2026-08-20T11:10:00.000Z',
      '2026-08-20T11:15:00.000Z',
      '2026-08-20T11:20:00.000Z',
    ]);
    expect(backfill.advanceTo?.toISOString()).toBe('2026-08-20T11:20:00.000Z');
  });

  it('plans a gap of any length in one tick', () => {
    const gap = {
      lastOccurrence: new Date('2020-01-01T00:00:00Z'),
      now: new Date('2026-08-20T11:20:01Z'),
    };
    const latest = dueOccurrences({
      schedule: { every: '1m' },
      phaseMs: 0,
      ...gap,
    });
    expect(latest.run.map((d) => d.toISOString())).toEqual(['2026-08-20T11:20:00.000Z']);
    const backfill = dueOccurrences({
      schedule: { every: '1m', catch_up: { backfill: { limit: 3 } } },
      phaseMs: 0,
      ...gap,
    });
    expect(backfill.run.map((d) => d.toISOString())).toEqual([
      '2026-08-20T11:17:00.000Z',
      '2026-08-20T11:18:00.000Z',
      '2026-08-20T11:19:00.000Z',
      '2026-08-20T11:20:00.000Z',
    ]);
    expect(backfill.advanceTo?.toISOString()).toBe('2026-08-20T11:20:00.000Z');
  });

  it('a never-advanced schedule owes only its newest due occurrence', () => {
    const plan = dueOccurrences({
      schedule: { every: '5m' },
      phaseMs: 0,
      lastOccurrence: null,
      now: new Date('2026-08-20T12:07:00Z'),
    });
    expect(plan.run.map((d) => d.toISOString())).toEqual(['2026-08-20T12:05:00.000Z']);
  });

  it('windows tile back to the previous occurrence, shifted by the delay', () => {
    expect(
      occurrenceWindow({ every: '5m', delay: '30s' }, new Date('2026-08-20T12:05:00Z')),
    ).toEqual({
      from: '2026-08-20T11:59:30.000Z',
      to: '2026-08-20T12:04:30.000Z',
      interval_ms: 300_000,
    });
  });

  it('evaluates a longer lookback without changing occurrence cadence', () => {
    const schedule = { every: '1m', window: '5m', delay: '30s' };
    const plan = dueOccurrences({
      schedule,
      phaseMs: 0,
      lastOccurrence: null,
      now: new Date('2026-08-20T12:05:00Z'),
    });
    expect(
      plan.run.map((occurrence) => ({
        at: occurrence.toISOString(),
        window: occurrenceWindow(schedule, occurrence),
      })),
    ).toEqual([
      {
        at: '2026-08-20T12:05:00.000Z',
        window: {
          from: '2026-08-20T11:59:30.000Z',
          to: '2026-08-20T12:04:30.000Z',
          interval_ms: 60_000,
        },
      },
    ]);
  });
});

describe('schedulePhase', () => {
  const refs = Array.from(
    { length: 100 },
    (_, index) => `@frames/pack/detectors.workflows.json#rule_${index}`,
  );

  it('is the same on every call and stays inside the interval', () => {
    const phases = refs.map((ref) => schedulePhase({ every: '5m', delay: '1m' }, ref));
    expect(refs.map((ref) => schedulePhase({ every: '5m' }, ref))).toEqual(phases);
    expect(phases.every((phase) => Number.isInteger(phase) && phase >= 0 && phase < 300_000)).toBe(
      true,
    );
  });

  it('stays inside the first 15 minutes of a longer interval', () => {
    const phases = ['1h', '1d'].flatMap((every) =>
      refs.map((ref) => schedulePhase({ every }, ref)),
    );
    expect(Math.max(...phases)).toBeLessThan(DEFAULT_PHASE_SPREAD_MS);
    expect(Math.max(...phases)).toBeGreaterThan(DEFAULT_PHASE_SPREAD_MS - 60_000);
  });

  it('spreads workflows with the same cadence over the interval', () => {
    const perMinute: Record<number, number> = {};
    for (const ref of refs) {
      const minute = Math.floor(schedulePhase({ every: '5m' }, ref) / 60_000);
      perMinute[minute] = (perMinute[minute] ?? 0) + 1;
    }
    expect(perMinute).toEqual({ 0: 19, 1: 15, 2: 27, 3: 20, 4: 19 });
  });

  it('is 0 for calendar cadences, which run at their authored time', () => {
    expect(schedulePhase({ every: { day: { at: '07:00' } }, timezone: AMS }, refs[0]!)).toBe(0);
  });

  it('takes an authored phase', () => {
    const phases = (schedule: ResolvedWorkflowSchedule) =>
      refs.map((ref) => schedulePhase(schedule, ref));
    /** Every phase lies in `[0, span)`, and the largest is within 10% of `span`. */
    const fills = (values: number[], span: number) =>
      values.every((value) => value >= 0 && value < span) && Math.max(...values) > span * 0.9;
    const calendar: ResolvedWorkflowSchedule = { every: { day: { at: '07:00' } }, timezone: AMS };
    expect({
      fixed: new Set(phases({ every: '5m', phase: { fixed: '30s' } })),
      'fixed at the occurrence': new Set(phases({ every: '5m', phase: { fixed: '0s' } })),
      'spread with a maximum': fills(
        phases({ every: '1d', phase: { spread: { max: '1m' } } }),
        60_000,
      ),
      'spread calendar cadence': fills(
        phases({ ...calendar, phase: { spread: {} } }),
        DEFAULT_PHASE_SPREAD_MS,
      ),
    }).toEqual({
      fixed: new Set([30_000]),
      'fixed at the occurrence': new Set([0]),
      'spread with a maximum': true,
      'spread calendar cadence': true,
    });
  });
});

describe('phased occurrences', () => {
  const schedule: ResolvedWorkflowSchedule = { every: '5m', delay: '1m' };
  const phaseMs = 90_000;
  const plan = (now: string) =>
    dueOccurrences({
      schedule,
      phaseMs,
      lastOccurrence: new Date('2026-08-20T12:00:00Z'),
      now: new Date(now),
    }).run.map((occurrence) => occurrence.toISOString());

  it('falls due the phase after the occurrence', () => {
    expect(occurrenceDue(new Date('2026-08-20T12:05:00Z'), phaseMs).toISOString()).toBe(
      '2026-08-20T12:06:30.000Z',
    );
    expect(plan('2026-08-20T12:06:29Z')).toEqual([]);
    expect(plan('2026-08-20T12:06:30Z')).toEqual(['2026-08-20T12:05:00.000Z']);
  });

  it('keeps the occurrence and its window when the phase defers the run', () => {
    const [occurrence] = dueOccurrences({
      schedule,
      phaseMs,
      lastOccurrence: new Date('2026-08-20T12:00:00Z'),
      now: new Date('2026-08-20T12:06:30Z'),
    }).run;
    expect(occurrenceWindow(schedule, occurrence!)).toEqual({
      from: '2026-08-20T11:59:00.000Z',
      to: '2026-08-20T12:04:00.000Z',
      interval_ms: 300_000,
    });
  });
});

describe('calendar occurrences', () => {
  describe('on a host outside UTC', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('resolves in the schedule timezone', () => {
      vi.stubEnv('TZ', 'America/New_York');
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/New_York');
      const schedule: ResolvedWorkflowSchedule = {
        every: { day: { at: '07:00' } },
        timezone: 'UTC',
      };
      const next = nextOccurrence(schedule, new Date('2026-08-20T12:00:00Z'));
      expect(next.toISOString()).toBe('2026-08-21T07:00:00.000Z');
      expect(occurrenceWindow(schedule, next)).toEqual({
        from: '2026-08-20T07:00:00.000Z',
        to: '2026-08-21T07:00:00.000Z',
        interval_ms: 86_400_000,
      });
    });
  });

  it('weekly at a wall-clock time in a timezone', () => {
    // 2026-08-20 is a Thursday; next Monday is the 24th. 07:00 CEST = 05:00Z.
    const next = nextOccurrence(
      { every: { week: { on: 'monday', at: '07:00' } }, timezone: AMS },
      new Date('2026-08-20T12:00:00Z'),
    );
    expect(next.toISOString()).toBe('2026-08-24T05:00:00.000Z');
  });

  it('monthly with month-end clamping', () => {
    // September has 30 days, so `on: 31` clamps to the 30th (00:00 CEST = 22:00Z the day before).
    const next = nextOccurrence(
      { every: { month: { on: 31 } }, timezone: AMS },
      new Date('2026-09-01T00:00:00Z'),
    );
    expect(next.toISOString()).toBe('2026-09-29T22:00:00.000Z');
  });

  it('a nonexistent spring-forward time resolves to the next valid instant', () => {
    // Europe/Amsterdam skips 02:00→03:00 on 2026-03-29; 02:30 does not exist.
    const next = nextOccurrence(
      { every: { day: { at: '02:30' } }, timezone: AMS },
      new Date('2026-03-28T12:00:00Z'),
    );
    // The clocks jump at 01:00Z; the next valid instant is 03:00 CEST = 01:00Z.
    expect(next.toISOString()).toBe('2026-03-29T01:00:00.000Z');
  });

  it('an ambiguous fall-back time resolves to its first occurrence', () => {
    // Europe/Amsterdam repeats 02:00–03:00 on 2026-10-25; 02:30 happens twice.
    const next = nextOccurrence(
      { every: { day: { at: '02:30' } }, timezone: AMS },
      new Date('2026-10-24T12:00:00Z'),
    );
    // First occurrence is CEST (+02:00): 02:30+02:00 = 00:30Z.
    expect(next.toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });

  it('evaluates the calendar day a spring-forward transition shortens', () => {
    // 2024-03-10 is 23 hours long in New York; stepping instants by whole
    // days from 03-09 23:30 EST skips the local date, and with it the
    // occurrence.
    const schedule = { every: { day: { at: '23:30' } }, timezone: 'America/New_York' };
    const next = nextOccurrence(schedule, new Date('2024-03-10T04:30:00Z'));
    expect(next.toISOString()).toBe('2024-03-11T03:30:00.000Z');
    const previous = occurrenceWindow(schedule, new Date('2024-03-12T03:30:00Z'));
    expect(previous.from).toBe('2024-03-11T03:30:00.000Z');
  });

  it('daily windows tile back to the previous day, across DST', () => {
    const window = occurrenceWindow(
      { every: { day: { at: '02:30' } }, timezone: AMS },
      new Date('2026-03-29T01:00:00.000Z'),
    );
    // The previous 02:30 was on the 28th at +01:00 (01:30Z), making a 23.5h window.
    expect(window).toEqual({
      from: '2026-03-28T01:30:00.000Z',
      to: '2026-03-29T01:00:00.000Z',
      interval_ms: 84_600_000,
    });
  });
});

describe('clampWindowToInterval', () => {
  const schedule: ResolvedWorkflowSchedule = { every: '1m', window: '30d' };
  const occurrence = new Date('2026-08-20T12:05:00Z');

  it('shrinks a wide lookback to one interval', () => {
    const capped = clampWindowToInterval(occurrenceWindow(schedule, occurrence));
    expect(capped).toEqual({
      from: '2026-08-20T12:04:00.000Z',
      to: '2026-08-20T12:05:00.000Z',
      interval_ms: 60_000,
    });
  });

  it('leaves a window already at or below one interval unchanged', () => {
    const narrow = occurrenceWindow({ every: '5m' }, occurrence);
    expect(clampWindowToInterval(narrow)).toBe(narrow);
  });
});

it('pins calendar cadence independently of lookback across daylight saving time', () => {
  expect(
    occurrenceWindow(
      { every: { day: { at: '02:30' } }, timezone: AMS, window: '3d' },
      new Date('2026-03-29T01:00:00Z'),
    ),
  ).toEqual({
    from: '2026-03-26T01:00:00.000Z',
    to: '2026-03-29T01:00:00.000Z',
    interval_ms: 84_600_000,
  });
});
