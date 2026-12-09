import { expect, it } from 'vitest';
import { dueOccurrences } from './schedule_math.ts';
import { RecoverySpread } from './recovery_spread.ts';

const occurrence = new Date('2026-09-14T10:00:00Z');
const at = (ms: number) => new Date(occurrence.getTime() + ms);

it('leaves on-time occurrences eligible', () => {
  expect(
    new RecoverySpread().select({
      ref: 'a',
      due: [occurrence],
      phaseMs: 1000,
      lastAttempted: null,
      now: at(6000),
      pollMs: 5000,
    }),
  ).toEqual([occurrence]);
});

it('spreads a startup batch across polls and keeps deadlines across repeated offers', () => {
  const spread = new RecoverySpread();
  const refs = Array.from({ length: 100 }, (_, i) => `workflow-${i}`);
  const batches = [];
  const waiting = new Set(refs);
  for (let elapsed = 0; elapsed <= 30_000; elapsed += 5000) {
    const ready = [...waiting].filter(
      (ref) =>
        spread.select({
          ref,
          due: [occurrence],
          phaseMs: 0,
          lastAttempted: null,
          now: at(60_000 + elapsed),
          pollMs: 5000,
        }).length > 0,
    );
    for (const ref of ready) {
      waiting.delete(ref);
    }
    batches.push(ready.length);
  }
  expect(waiting.size).toBe(0);
  expect(batches.filter((size) => size > 0).length).toBeGreaterThan(4);
  expect(Math.max(...batches)).toBeLessThan(30);
});

it('paces backfills in order even after a delayed poll and leaves admission retries eligible', () => {
  const spread = new RecoverySpread();
  const due = [at(-600_000), at(-300_000), occurrence];
  spread.select({ ref: 'a', due, phaseMs: 0, lastAttempted: null, now: at(60_000), pollMs: 5000 });
  expect(
    spread.select({
      ref: 'a',
      due,
      phaseMs: 0,
      lastAttempted: null,
      now: at(120_000),
      pollMs: 5000,
    }),
  ).toEqual([due[0]]);
  expect(
    spread.select({
      ref: 'a',
      due,
      phaseMs: 0,
      lastAttempted: null,
      now: at(180_000),
      pollMs: 5000,
    }),
  ).toEqual([due[0]]);
  expect(
    spread.select({
      ref: 'a',
      due: due.slice(1),
      phaseMs: 0,
      lastAttempted: due[0]!.toISOString(),
      now: at(180_000),
      pollMs: 5000,
    }),
  ).toEqual([]);
  expect(
    spread.select({
      ref: 'a',
      due: due.slice(1),
      phaseMs: 0,
      lastAttempted: due[0]!.toISOString(),
      now: at(189_999),
      pollMs: 5000,
    }),
  ).toEqual([]);
  expect(
    spread.select({
      ref: 'a',
      due: due.slice(1),
      phaseMs: 0,
      lastAttempted: due[0]!.toISOString(),
      now: at(190_000),
      pollMs: 5000,
    }),
  ).toEqual([due[1]]);
  expect(
    spread.select({
      ref: 'a',
      due: due.slice(2),
      phaseMs: 0,
      lastAttempted: due[1]!.toISOString(),
      now: at(195_000),
      pollMs: 5000,
    }),
  ).toEqual([]);
  expect(
    spread.select({
      ref: 'a',
      due: due.slice(2),
      phaseMs: 0,
      lastAttempted: due[1]!.toISOString(),
      now: at(205_000),
      pollMs: 5000,
    }),
  ).toEqual([due[2]]);
  expect(
    spread.select({
      ref: 'a',
      due: [at(300_000)],
      phaseMs: 0,
      lastAttempted: occurrence.toISOString(),
      now: at(301_000),
      pollMs: 5000,
    }),
  ).toEqual([at(300_000)]);
});

it('forgets removed workflows and empty plans', () => {
  const spread = new RecoverySpread();
  spread.select({
    ref: 'a',
    due: [occurrence],
    phaseMs: 0,
    lastAttempted: null,
    now: at(60_000),
    pollMs: 5000,
  });
  spread.retain(new Set());
  expect(
    spread.select({
      ref: 'a',
      due: [occurrence],
      phaseMs: 0,
      lastAttempted: null,
      now: at(1000),
      pollMs: 5000,
    }),
  ).toEqual([occurrence]);
  spread.select({
    ref: 'a',
    due: [occurrence],
    phaseMs: 0,
    lastAttempted: null,
    now: at(60_000),
    pollMs: 5000,
  });
  spread.select({
    ref: 'a',
    due: [],
    phaseMs: 0,
    lastAttempted: null,
    now: at(60_000),
    pollMs: 5000,
  });
  expect(
    spread.select({
      ref: 'a',
      due: [occurrence],
      phaseMs: 0,
      lastAttempted: null,
      now: at(1000),
      pollMs: 5000,
    }),
  ).toEqual([occurrence]);
});

it.each([
  { name: 'latest', schedule: { every: '10s' as const }, pollStep: 10_000 },
  {
    name: 'backfill',
    schedule: { every: '10s' as const, catch_up: { backfill: { limit: 1 } } },
    pollStep: 5000,
  },
])('admits $name recovery while the due plan rolls forward', ({ schedule, pollStep }) => {
  const spread = new RecoverySpread();
  let lastOccurrence = at(-60_000);
  const admitted = [];
  for (let elapsed = 6000; elapsed < 120_000; elapsed += pollStep) {
    const now = at(elapsed);
    const due = dueOccurrences({ schedule, phaseMs: 0, lastOccurrence, now }).run;
    for (const selected of spread.select({
      ref: '@frames/test.workflows.json#rule',
      due,
      phaseMs: 0,
      lastAttempted: lastOccurrence.toISOString(),
      now,
      pollMs: 5000,
    })) {
      admitted.push({ elapsed, occurrence: selected.getTime() - occurrence.getTime() });
      lastOccurrence = selected;
    }
  }
  expect(admitted.length).toBeGreaterThan(1);
  expect(admitted[0]).toEqual({
    elapsed: schedule.catch_up ? 21_000 : 26_000,
    occurrence: schedule.catch_up ? 10_000 : 20_000,
  });
  expect(admitted.at(-1)!.elapsed).toBeGreaterThan(90_000);
});
