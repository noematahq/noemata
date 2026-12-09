import { describe, expect, test } from 'vitest';
import { timestamp, TimeUnit, type DataType } from '@uwdata/flechette';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { Table } from '@noemata/table/table.ts';
import { carryTimeContext, type TimeContext } from '@noemata/table/time_context.ts';
import {
  alignedTime,
  bucketGrid,
  scaffoldColumns,
  shiftTemporalColumn,
  timeAxisColumn,
  timeAxisColumnOf,
  timePointerColumns,
} from './time_context.ts';
import { timeContextFrom } from './time_context_from.ts';

const utc = (s: string): number => new Date(`${s}Z`).getTime();

const WINDOW = { start: utc('2026-01-01T00:00:00'), end: utc('2026-01-01T12:00:00') };
/** {@link WINDOW} with a comparison offset of its own width. */
const COMPARED_WINDOW = { ...WINDOW, comparison: { value: -12, unit: 'hours' } } as const;
const HALF_DAY = 12 * 60 * 60 * 1000;

/** Bucket widths the query compiler would derive for `WINDOW` at each resolution. */
const HOURLY = { value: 1, unit: 'hours' } as const;
const SIX_HOURLY = { value: 6, unit: 'hours' } as const;

/** A context rendered with its instants as ISO strings, so a diff reads. */
function serializeTimeContext(time: TimeContext | undefined): unknown {
  if (time === undefined) {
    return undefined;
  }
  const iso = ({ start, end }: { start: number; end: number }) => ({
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
  });
  return {
    window: iso(time.window),
    effective: iso(time.effective),
    shiftMs: time.shiftMs,
    timezone: time.timezone,
    buckets: time.buckets,
    timestampColumn: time.timestampColumn,
  };
}

describe('timeContextFrom', () => {
  test('a plain bucketed window', () => {
    const time = timeContextFrom(
      { timerange: WINDOW, resolution: 'low', interval: HOURLY },
      { bucketColumn: 'bucket', timestampColumn: '_ts' },
    );
    expect(serializeTimeContext(time)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: { column: 'bucket', interval: { value: 1, unit: 'hours' } },
      timestampColumn: '_ts',
    });
  });

  test('a shift moves the effective window and records the offset back', () => {
    const time = timeContextFrom(
      {
        timerange: WINDOW,
        transform: { shift: { value: -1, unit: 'hours' } },
        resolution: 'low',
        interval: HOURLY,
      },
      { bucketColumn: 'bucket' },
    );
    expect(serializeTimeContext(time)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2025-12-31T23:00:00.000Z', end: '2026-01-01T11:00:00.000Z' },
      shiftMs: 60 * 60 * 1000,
      timezone: 'UTC',
      buckets: { column: 'bucket', interval: { value: 1, unit: 'hours' } },
      timestampColumn: undefined,
    });
  });

  test('previous_period shifts by the comparison offset', () => {
    const time = timeContextFrom(
      { timerange: COMPARED_WINDOW, transform: { shift: 'previous_period' } },
      { timestampColumn: '_ts' },
    );
    expect(serializeTimeContext(time)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2025-12-31T12:00:00.000Z', end: '2026-01-01T00:00:00.000Z' },
      shiftMs: 12 * 60 * 60 * 1000,
      timezone: 'UTC',
      buckets: undefined,
      timestampColumn: '_ts',
    });
  });

  test('expand widens the effective window without displacing its rows', () => {
    // The expanded window grows on both sides, so its rows already sit at the
    // instants the ambient axis shows them at. Deriving the shift from the two
    // start bounds would report the expansion as a displacement and move every
    // row an hour to the right.
    const time = timeContextFrom(
      { timerange: WINDOW, transform: { expand: { value: 1, unit: 'hours' } } },
      {},
    );
    expect(serializeTimeContext(time)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2025-12-31T23:00:00.000Z', end: '2026-01-01T13:00:00.000Z' },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: undefined,
      timestampColumn: undefined,
    });
  });

  test('no window yields no context', () => {
    expect(timeContextFrom({ resolution: 'high' }, { bucketColumn: 'bucket' })).toBeUndefined();
  });

  test('a window starting at the epoch is still a window', () => {
    const time = timeContextFrom({ timerange: { start: 0, end: 1_000 } }, {});
    expect(time?.window).toEqual({ start: 0, end: 1_000 });
  });

  test('no resolution yields no buckets even with a bucket column named', () => {
    const time = timeContextFrom({ timerange: WINDOW }, { bucketColumn: 'bucket' });
    expect(time?.buckets).toBeUndefined();
  });

  test('no bucket column yields no buckets even with a resolution set', () => {
    const time = timeContextFrom({ timerange: WINDOW, resolution: 'high', interval: HOURLY }, {});
    expect(time?.buckets).toBeUndefined();
  });

  test('a bucketed context that lost its interval throws', () => {
    // Deriving a replacement width here would answer with one the SQL may never
    // have used. A window with no resolution is unbucketed, so it stays legal.
    expect(() => timeContextFrom({ timerange: WINDOW, resolution: 'low' }, {})).toThrow(
      /must carry the `interval`/,
    );
    expect(timeContextFrom({ timerange: WINDOW }, {})?.buckets).toBeUndefined();
  });

  test('the window bounds and the bucket width are copies, not references into the query context', () => {
    const timerange = { ...WINDOW };
    const interval: TimeInterval = { ...HOURLY };
    const time = timeContextFrom(
      { timerange, resolution: 'low', interval },
      { bucketColumn: 'b' },
    )!;
    expect(time.window).not.toBe(timerange);
    expect(time.effective).not.toBe(timerange);
    expect(time.buckets?.interval).not.toBe(interval);
    timerange.start = 0;
    interval.value = 99;
    expect(time.window.start).toBe(WINDOW.start);
    expect(time.effective.start).toBe(WINDOW.start);
    expect(time.buckets?.interval).toEqual(HOURLY);
  });
});

describe('carryTimeContext', () => {
  const time = timeContextFrom(
    { timerange: WINDOW, resolution: 'low', interval: HOURLY },
    { bucketColumn: 'bucket', timestampColumn: '_ts' },
  );

  test('a rename moves both pointers', () => {
    const carried = carryTimeContext(time, {
      columns: ['t', 'stamp', 'value'],
      renames: { bucket: 't', _ts: 'stamp' },
    });
    expect(carried?.buckets).toEqual({
      column: 't',
      interval: { value: 1, unit: 'hours' },
    });
    expect(carried?.timestampColumn).toBe('stamp');
  });

  test('dropping the bucket column drops the whole buckets entry', () => {
    const carried = carryTimeContext(time, { columns: ['_ts', 'value'] });
    expect(serializeTimeContext(carried)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: undefined,
      timestampColumn: '_ts',
    });
  });

  test('the window survives losing every pointer', () => {
    const carried = carryTimeContext(time, { columns: ['value'] });
    expect(serializeTimeContext(carried)).toEqual({
      window: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      effective: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
      shiftMs: 0,
      timezone: 'UTC',
      buckets: undefined,
      timestampColumn: undefined,
    });
  });

  test('an unaffected column set returns the same instance', () => {
    expect(carryTimeContext(time, { columns: ['bucket', '_ts', 'value'] })).toBe(time);
  });

  test('no context carries to no context', () => {
    expect(carryTimeContext(undefined, { columns: ['bucket'] })).toBeUndefined();
  });

  test('a column named after an Object prototype member is not read through it', () => {
    // `renames['constructor']` resolves to `Object`'s own constructor unless
    // the lookup is guarded, which would rewrite the pointer to a function
    // and then prune it as a column the output does not have.
    const named = timeContextFrom({ timerange: WINDOW }, { timestampColumn: 'constructor' });
    const carried = carryTimeContext(named, { columns: ['constructor'], renames: {} });
    expect(carried?.timestampColumn).toBe('constructor');
  });
});

describe('timeAxisColumn', () => {
  test('is the bucket even when the query also returned a timestamp', () => {
    // Everything downstream reads the answer as a bucket start: the grid
    // completes it, a rect measures its width from it, and a gap-filled row
    // has no per-row timestamp at all.
    const time = timeContextFrom(
      { timerange: WINDOW, resolution: 'low', interval: HOURLY },
      { bucketColumn: 'bucket', timestampColumn: '_ts' },
    );
    expect(timeAxisColumn(time!)).toBe('bucket');
    expect(timePointerColumns(time!)).toEqual(['bucket', '_ts']);
  });

  test('falls back to the timestamp, and to nothing when neither survived', () => {
    const unbucketed = timeContextFrom({ timerange: WINDOW }, { timestampColumn: '_ts' })!;
    expect(timeAxisColumn(unbucketed)).toBe('_ts');
    expect(timeAxisColumn(timeContextFrom({ timerange: WINDOW }, {})!)).toBeUndefined();
  });

  test('reads off a table, and reports nothing for one with no context', () => {
    const time = timeContextFrom(
      { timerange: WINDOW, resolution: 'low', interval: HOURLY },
      { bucketColumn: 'b' },
    );
    const table = Table.fromArrays({ b: [WINDOW.start], v: [1] });
    expect(timeAxisColumnOf(table.withTimeContext(time))).toBe('b');
    expect(timeAxisColumnOf(table)).toBeUndefined();
  });
});

describe('scaffoldColumns', () => {
  test('covers every reserved query name plus the context’s own pointers', () => {
    const time = timeContextFrom(
      { timerange: WINDOW, resolution: 'low', interval: HOURLY },
      { bucketColumn: 'bucket', timestampColumn: '_ts' },
    );
    const table = Table.fromArrays({
      bucket: [WINDOW.start],
      _ts: [WINDOW.start],
      _time_start: [WINDOW.start],
      _time_end: [WINDOW.end],
      cost: [1],
    }).withTimeContext(time);
    expect([...scaffoldColumns(table)].filter((name) => table.hasColumn(name)).sort()).toEqual([
      '_time_end',
      '_time_start',
      '_ts',
      'bucket',
    ]);
  });
});

describe('bucketGrid', () => {
  test('enumerates the effective window’s buckets, calendar-aligned', () => {
    const time = timeContextFrom(
      {
        timerange: WINDOW,
        resolution: { high: { min_interval: { value: 6, unit: 'hours' } } },
        interval: SIX_HOURLY,
      },
      { bucketColumn: 'bucket' },
    )!;
    expect(Array.from(bucketGrid(time)!, (ms) => new Date(ms).toISOString())).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T06:00:00.000Z',
    ]);
  });

  test('grids the shifted window the rows sit in, not the displayed one', () => {
    const time = timeContextFrom(
      {
        timerange: COMPARED_WINDOW,
        transform: { shift: 'previous_period' },
        resolution: { high: { min_interval: { value: 6, unit: 'hours' } } },
        interval: SIX_HOURLY,
      },
      { bucketColumn: 'bucket' },
    )!;
    expect(Array.from(bucketGrid(time)!, (ms) => new Date(ms).toISOString())).toEqual([
      '2025-12-31T12:00:00.000Z',
      '2025-12-31T18:00:00.000Z',
    ]);
  });

  test('is frozen, memoized on the buckets object, and absent when unbucketed', () => {
    const time = timeContextFrom(
      { timerange: WINDOW, resolution: 'low', interval: HOURLY },
      { bucketColumn: 'b' },
    )!;
    const grid = bucketGrid(time)!;
    expect(bucketGrid(time)).toBe(grid);
    // A rename keeps the pointer's identity for the grid it names.
    const renamed = carryTimeContext(time, { columns: ['t'], renames: { b: 't' } })!;
    expect(bucketGrid(renamed)).toEqual(grid);
    expect(bucketGrid(timeContextFrom({ timerange: WINDOW }, {})!)).toBeUndefined();
  });
});

describe('alignedTime', () => {
  const shifted = (columns: Record<string, unknown[]>, types?: Record<string, DataType>) =>
    Table.fromArrays(columns, { types }).withTimeContext(
      timeContextFrom(
        { timerange: COMPARED_WINDOW, transform: { shift: 'previous_period' } },
        { timestampColumn: '_ts' },
      ),
    );

  test('adds the shift to every cell, keeping nulls and the Arrow type', () => {
    const table = shifted(
      { _ts: [WINDOW.start - HALF_DAY, null], v: [1, 2] },
      { _ts: timestamp(TimeUnit.MILLISECOND) },
    );
    const aligned = alignedTime(table, '_ts')!;
    expect(Array.from(aligned.toArray())).toEqual([WINDOW.start, null]);
    expect(aligned.type.typeId).toBe(table.getChild('_ts').type.typeId);
  });

  test('is the axis column itself when nothing is shifted', () => {
    const table = Table.fromArrays({ bucket: [new Date(WINDOW.start)] }).withTimeContext(
      timeContextFrom(
        { timerange: WINDOW, resolution: 'low', interval: HOURLY },
        { bucketColumn: 'bucket' },
      ),
    );
    expect(alignedTime(table, 'bucket')).toBe(table.getChild('bucket'));
  });

  test('is memoized per (context, column) pair', () => {
    const table = shifted(
      { _ts: [WINDOW.start - HALF_DAY], v: [1] },
      { _ts: timestamp(TimeUnit.MILLISECOND) },
    );
    expect(alignedTime(table, '_ts')).toBe(alignedTime(table, '_ts'));
  });

  test('shiftTemporalColumn refuses a column that is not a timestamp', () => {
    const table = Table.fromArrays(
      { label: ['a'], at: [WINDOW.start] },
      { types: { at: timestamp(TimeUnit.MILLISECOND) } },
    );
    expect(shiftTemporalColumn(table.getChild('label'), 1)).toBeUndefined();
    expect(Array.from(shiftTemporalColumn(table.getChild('at'), 5)!.toArray())).toEqual([
      WINDOW.start + 5,
    ]);
  });

  test('degrades rather than doing arithmetic on a column that is not temporal', () => {
    expect(alignedTime(shifted({ _ts: ['not a time'], v: [1] }), '_ts')).toBeUndefined();
    expect(alignedTime(Table.fromArrays({ v: [1] }), 'v')).toBeUndefined();
  });
});
