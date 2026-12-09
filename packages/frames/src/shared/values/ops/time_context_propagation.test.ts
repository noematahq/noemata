import { describe, expect, test } from 'vitest';
import { timestamp, TimeUnit } from '@uwdata/flechette';
import { type TimeContext } from '@noemata/table/time_context.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { count } from '@noemata/table/ops/aggregators.ts';
import { groupbyTable } from '@noemata/table/ops/groupby.ts';
import { rollupTable } from '@noemata/table/ops/rollup.ts';
import { nestTable } from '@noemata/table/ops/nest.ts';
import { unnestTable } from '@noemata/table/ops/unnest.ts';
import { timeContextFrom } from '../../time/time_context_from.ts';

const utc = (s: string): number => new Date(`${s}Z`).getTime();

const WINDOW = { start: utc('2026-01-01T00:00:00'), end: utc('2026-01-01T12:00:00') };

const TIME = timeContextFrom(
  { timerange: WINDOW, resolution: 'low', interval: { value: 1, unit: 'hours' } },
  { bucketColumn: 'bucket', timestampColumn: '_ts' },
)!;

/** The pointers an op is expected to move, plus whether the window survived. */
function serializePointers(table: Table): unknown {
  const time: TimeContext | undefined = table.meta.time;
  if (time === undefined) {
    return undefined;
  }
  return {
    window: time.window,
    bucketColumn: time.buckets?.column,
    interval: time.buckets?.interval,
    timestampColumn: time.timestampColumn,
  };
}

const INTACT = {
  window: WINDOW,
  bucketColumn: 'bucket',
  interval: { value: 1, unit: 'hours' },
  timestampColumn: '_ts',
};

function source(): Table {
  return Table.fromArrays(
    {
      bucket: [utc('2026-01-01T00:00:00'), utc('2026-01-01T01:00:00')],
      _ts: [utc('2026-01-01T00:30:00'), utc('2026-01-01T01:30:00')],
      service: ['cart', 'cart'],
      value: [1, 2],
    },
    {
      types: {
        bucket: timestamp(TimeUnit.MILLISECOND, 'UTC'),
        _ts: timestamp(TimeUnit.MILLISECOND, 'UTC'),
      },
    },
  ).withTimeContext(TIME);
}

describe('a pointer only survives while its column does', () => {
  test('a stamp naming a column the table does not have is pruned on construction', () => {
    const stamped = Table.fromArrays({ value: [1] }).withTimeContext(TIME);
    expect(serializePointers(stamped)).toEqual({
      window: WINDOW,
      bucketColumn: undefined,
      interval: undefined,
      timestampColumn: undefined,
    });
  });

  test('a projection built outside values/ops is pruned the same way', () => {
    // Every construction path funnels through the `Table` constructor, so a
    // producer that projects columns without going through `select` — the
    // in-memory query plan does — cannot leave a pointer dangling.
    const projected = Table.fromColumns([['value', source().getChild('value')]], source().meta);
    expect(serializePointers(projected)).toEqual({
      window: WINDOW,
      bucketColumn: undefined,
      interval: undefined,
      timestampColumn: undefined,
    });
  });
});

describe('ops that preserve the column set forward the time context verbatim', () => {
  const cases: Record<string, (table: Table) => Table> = {
    filter: (t) => t.filter((row) => row.value === 1),
    orderby: (t) => t.orderby([{ column: 'value', direction: 'desc' }]),
    slice: (t) => t.slice(0, 1),
    dedupe: (t) => t.dedupe(['service']),
    take: (t) => t.take([1, 0]),
    map: (t) => t.map({ value: { fn: (row) => (row.value as number) * 2 } }),
    derive: (t) => t.derive({ doubled: { fn: (row) => (row.value as number) * 2 } }),
    append: (t) => t.append(['extra', Column.fromArray([1, 2])]),
    'select of every column': (t) => t.select(t.names),
  };

  for (const [name, op] of Object.entries(cases)) {
    test(name, () => {
      expect(serializePointers(op(source()))).toEqual(INTACT);
    });
  }
});

describe('ops that change the column set carry the pointers', () => {
  test('select keeps the pointers it projects', () => {
    expect(serializePointers(source().select(['bucket', 'value']))).toEqual({
      ...INTACT,
      timestampColumn: undefined,
    });
  });

  test('select without either time column keeps only the window', () => {
    expect(serializePointers(source().select(['service', 'value']))).toEqual({
      window: WINDOW,
      bucketColumn: undefined,
      interval: undefined,
      timestampColumn: undefined,
    });
  });

  test('drop prunes the pointer at the dropped column', () => {
    expect(serializePointers(source().drop(['bucket']))).toEqual({
      ...INTACT,
      bucketColumn: undefined,
      interval: undefined,
    });
  });

  test('rename moves the pointers with their columns', () => {
    expect(serializePointers(source().rename({ bucket: 't', _ts: 'stamp' }))).toEqual({
      ...INTACT,
      bucketColumn: 't',
      timestampColumn: 'stamp',
    });
  });

  test('rollup keeps a pointer at a surviving group key', () => {
    const grouped = groupbyTable(source(), ['bucket']);
    const rolled = rollupTable(grouped, { rows: { column: 'value', aggregator: count } });
    expect(serializePointers(rolled)).toEqual({ ...INTACT, timestampColumn: undefined });
  });

  test('nest prunes pointers at columns that moved into the nested value', () => {
    const nested = nestTable(source(), ['bucket'], 'rows');
    expect(serializePointers(nested)).toEqual({ ...INTACT, timestampColumn: undefined });
  });

  test('a decoded sub-table carries the pointers at its own columns', () => {
    const nested = nestTable(source(), ['bucket'], 'rows');
    const subTable = nested.getChild<Table>('rows').raw(0)!;
    expect(serializePointers(subTable)).toEqual({
      ...INTACT,
      bucketColumn: undefined,
      interval: undefined,
    });
  });

  test('unnest restores the pointers the sidecar kept for the unpacked columns', () => {
    const nested = nestTable(source(), ['bucket'], 'rows');
    expect(serializePointers(unnestTable(nested, 'rows'))).toEqual(INTACT);
  });
});

describe('combining ops keep the left context', () => {
  const right = (): Table =>
    Table.fromArrays({ service: ['cart'], region: ['eu'] }).withTimeContext(
      timeContextFrom({ timerange: { start: 0, end: 1 } }, { timestampColumn: 'region' })!,
    );

  test('joinLeft', () => {
    expect(serializePointers(source().joinLeft(right(), [['service', 'service']]))).toEqual(INTACT);
  });

  test('cross', () => {
    expect(serializePointers(source().cross(right()))).toEqual(INTACT);
  });

  test('a right-hand context never reaches a left table without one', () => {
    const plain = Table.fromArrays({ service: ['cart'], value: [1] });
    expect(serializePointers(plain.joinLeft(right(), [['service', 'service']]))).toBeUndefined();
  });
});
