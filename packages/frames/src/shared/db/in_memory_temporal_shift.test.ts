import { afterEach, expect, it, vi } from 'vitest';
import { TimeUnit, timestamp } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { Table } from '@noemata/table/table.ts';
import { compileCalendarShift, shiftTemporalDuration } from './in_memory_temporal_shift.ts';
import { InMemoryTemporalOverflowError } from './in_memory_temporal_overflow_error.ts';
import { executeInMemoryPlan } from './execute_in_memory_plan.ts';
import { inMemorySchemas } from './in_memory_schema.ts';

afterEach(() => vi.restoreAllMocks());

it('leaves empty input and unchosen calendar branches unevaluated', () => {
  const input = Table.fromArrays(
    { t: [1, 2] },
    { types: { t: timestamp(TimeUnit.MILLISECOND, 'UTC') } },
  );
  const tables = new Map([['ext', input]]);
  const conversions = vi.spyOn(Date.prototype, 'setUTCFullYear');
  for (const sql of [
    'SELECT t + INTERVAL 1 DAY AS value FROM ext WHERE false',
    'SELECT CASE WHEN t IS NOT NULL THEN t ELSE t + INTERVAL 1 DAY END AS value FROM ext',
  ]) {
    const { plan: planned, parameters } = planInMemoryQuery(
      testDialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      testDialect,
    );
    if (!isInMemoryPlan(planned)) {
      throw new Error(planned.remote.reason);
    }
    executeInMemoryPlan(planned.in_memory, tables, { parameters, program: null });
  }
  expect(conversions).not.toHaveBeenCalled();
});

it('checks duration overflow without rounding safe timestamp arithmetic', () => {
  expect(shiftTemporalDuration(-1, 1000)).toBe(999);
  expect(() => shiftTemporalDuration(Number(1n << 63n), 1000)).toThrow(
    InMemoryTemporalOverflowError,
  );
});

it.each([
  't * INTERVAL 1 DAY',
  'INTERVAL 1 DAY - t',
  't + INTERVAL 0.5 DAY',
  't + INTERVAL 9007199254740992 DAY',
  'toDateTime64(t, 0) + INTERVAL 1 DAY',
  'toDateTime64(t, 4)',
  'toDateTime64(t, 9) + INTERVAL 1 DAY',
  "fromUnixTimestamp64Milli(1, 'invalid-zone') + INTERVAL 1 DAY",
  "toDateTime64(t, 3, 'Europe/Amsterdam') + INTERVAL 1 DAY",
  "fromUnixTimestamp64Milli(1, 'Europe/Amsterdam') + INTERVAL 1 DAY",
])('refuses unsupported interval semantics: %s', (expression) => {
  const tables = new Map([
    ['ext', Table.fromArrays({ t: [1] }, { types: { t: timestamp(TimeUnit.MILLISECOND, 'UTC') } })],
  ]);
  expect(
    isInMemoryPlan(
      planInMemoryQuery(
        testDialect.parseOrThrow(q.uncached, `SELECT ${expression} AS value FROM ext`),
        inMemorySchemas(tables),
        {},
        testDialect,
      ).plan,
    ),
  ).toBe(false);
});

it('refuses non-UTC arithmetic from a session timezone override', () => {
  const dialect = testDialect.withQuerySettings({ session_timezone: 'Europe/Amsterdam' });
  if (dialect === undefined) {
    throw new Error('unsupported timezone');
  }
  const input = Table.fromArrays({ v: [1] });
  const tables = new Map([['ext', input]]);
  const sql = `SELECT fromUnixTimestamp64Milli(${Date.parse('2024-03-30T11:00:00Z')}) + INTERVAL 1 DAY AS value FROM ext`;
  const { plan: planned } = planInMemoryQuery(
    dialect.parseOrThrow(q.uncached, sql),
    inMemorySchemas(tables),
    {},
    dialect,
  );
  expect(isInMemoryPlan(planned)).toBe(false);
});

it.each(['invalid-zone', true, 0])(
  'refuses an invalid session timezone: %s',
  (session_timezone) => {
    expect(testDialect.withQuerySettings({ session_timezone })).toBeUndefined();
  },
);

it.each(['UTC', 'Europe/Amsterdam', 'America/New_York', 'Asia/Kathmandu'])(
  'admits interval arithmetic only for UTC columns: %s',
  (timezone) => {
    const tables = new Map([
      [
        'ext',
        Table.fromArrays({ t: [0] }, { types: { t: timestamp(TimeUnit.MILLISECOND, timezone) } }),
      ],
    ]);
    for (const unit of ['SECOND', 'DAY', 'MONTH', 'YEAR']) {
      const { plan } = planInMemoryQuery(
        testDialect.parseOrThrow(q.uncached, `SELECT t + INTERVAL 1 ${unit} AS v FROM ext`),
        inMemorySchemas(tables),
        {},
        testDialect,
      );
      expect(isInMemoryPlan(plan)).toBe(timezone === 'UTC');
    }
  },
);

it.each([
  ['month', '1969-02-28T23:59:59.999Z', '1969-03-31T23:59:59.999Z'],
  ['year', '1968-02-28T23:59:59.999Z', '1969-02-27T23:59:59.999Z'],
  ['month', '2024-01-31T12:34:56.789Z', '2024-02-29T12:34:56.789Z'],
  ['month', '2023-01-31T12:34:56.789Z', '2023-02-28T12:34:56.789Z'],
  ['year', '2024-02-29T12:34:56.789Z', '2025-02-28T12:34:56.789Z'],
  ['day', '1969-12-31T23:59:59.999Z', '1970-01-01T23:59:59.999Z'],
] as const)('preserves UTC calendar semantics for %s at %s', (unit, source, expected) => {
  const shift = compileCalendarShift({
    expression: { column: { ref: 0 } },
    unit,
    amount: 1,
    min_year: 0,
    max_year: 9999,
  });
  expect(shift(Date.parse(source))).toBe(Date.parse(expected));
});

it('performs day arithmetic without per-row date conversion for unordered inputs', () => {
  const shift = compileCalendarShift({
    expression: { column: { ref: 0 } },
    unit: 'day',
    amount: 1,
    min_year: 0,
    max_year: 9999,
  });
  const conversions = vi.spyOn(Date.prototype, 'setTime');
  const start = Date.parse('2024-01-01T12:00:00Z');
  let correct = true;
  for (let row = 0; row < 100_000; row++) {
    const input = start + (row % 365) * 86400000 + row;
    correct &&= shift(input) === input + 86400000;
  }
  expect(correct).toBe(true);
  expect(conversions).not.toHaveBeenCalled();
});
