import { describe, expect, test } from 'vitest';
import {
  dictionary,
  float32,
  int32,
  tableFromIPC,
  tableToIPC,
  timestamp,
  TimeUnit,
  Type,
  uint8,
  utf8,
} from '@uwdata/flechette';
import type { TimeContext } from '@noemata/table/time_context.ts';
import { Table } from '@noemata/table/table.ts';
import { nestTable } from '@noemata/table/ops/nest.ts';
import { densify } from './densify.ts';

/** The bucket axis a timeseries result's context points at. */
const BUCKET = '_time_bucket';

const MINUTE = 60_000;

/** A three-bucket minute grid over `[0, 3m)`: the universe a gap-fill completes. */
const MINUTE_GRID: TimeContext = {
  window: { start: 0, end: 3 * MINUTE },
  effective: { start: 0, end: 3 * MINUTE },
  shiftMs: 0,
  timezone: 'UTC',
  buckets: { column: BUCKET, interval: { value: 1, unit: 'minutes' } },
};

/** A bucketed result: a real `Timestamp` axis carrying the context that grids it. */
function bucketedTable(columns: Record<string, unknown[]>, time: TimeContext = MINUTE_GRID): Table {
  return Table.fromArrays(columns, {
    types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) },
  }).withTimeContext(time);
}

function serialize(table: Table): Record<string, unknown>[] {
  return [...table].map((row) => ({ ...row }));
}

function sortRows(rows: Record<string, unknown>[], keys: string[]): Record<string, unknown>[] {
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const av = a[k] as number | string;
      const bv = b[k] as number | string;
      if (av < bv) return -1;
      if (av > bv) return 1;
    }
    return 0;
  });
}

describe('densify()', () => {
  describe('with grouping columns (cross join)', () => {
    test('fills missing (timestamp, group) combinations with the fill value', () => {
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 2, group: 'a', value: 3 },
        { [BUCKET]: 1, group: 'b', value: 10 },
      ]);

      const dense = densify(sparse, {
        along: BUCKET,
        by: ['group'],
        fill: 0,
      });

      expect(sortRows(serialize(dense), [BUCKET, 'group'])).toEqual([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: 'b', value: 0 },
        { [BUCKET]: 1, group: 'a', value: 0 },
        { [BUCKET]: 1, group: 'b', value: 10 },
        { [BUCKET]: 2, group: 'a', value: 3 },
        { [BUCKET]: 2, group: 'b', value: 0 },
      ]);
    });

    test('preserves bigint group keys and metrics while filling rows', () => {
      const sparse = Table.fromArrays(
        {
          [BUCKET]: [0, 2 * MINUTE],
          group: [9007199254740993n, 9007199254740993n],
          value: [9007199254740995n, 9007199254740997n],
        },
        {
          types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND) },
        },
      ).withTimeContext(MINUTE_GRID);

      expect(serialize(densify(sparse, { along: BUCKET, by: ['group'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, group: 9007199254740993n, value: 9007199254740995n },
        { [BUCKET]: MINUTE, group: 9007199254740993n, value: 0n },
        { [BUCKET]: 2 * MINUTE, group: 9007199254740993n, value: 9007199254740997n },
      ]);
    });

    test('uses null as the fill value when fill is null', () => {
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 1, group: 'b', value: 10 },
      ]);

      const dense = densify(sparse, {
        along: BUCKET,
        by: ['group'],
        fill: null,
      });

      expect(sortRows(serialize(dense), [BUCKET, 'group'])).toEqual([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: 'b', value: null },
        { [BUCKET]: 1, group: 'a', value: null },
        { [BUCKET]: 1, group: 'b', value: 10 },
      ]);
    });

    test('fills integer and float columns without changing their types or values', () => {
      const sparse = Table.fromArrays(
        {
          [BUCKET]: [0, 2, 1],
          group: ['a', 'a', 'b'],
          count: [1, 3, 10],
          ratio: [0.5, 0.25, 0.125],
        },
        { types: { count: int32(), ratio: float32() } },
      );

      const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });

      expect(dense.getChild('count').type).toEqual(int32());
      expect(dense.getChild('ratio').type).toEqual(float32());
      expect(sortRows(serialize(dense), [BUCKET, 'group'])).toEqual([
        { [BUCKET]: 0, group: 'a', count: 1, ratio: 0.5 },
        { [BUCKET]: 0, group: 'b', count: 0, ratio: 0 },
        { [BUCKET]: 1, group: 'a', count: 0, ratio: 0 },
        { [BUCKET]: 1, group: 'b', count: 10, ratio: 0.125 },
        { [BUCKET]: 2, group: 'a', count: 3, ratio: 0.25 },
        { [BUCKET]: 2, group: 'b', count: 0, ratio: 0 },
      ]);
    });

    test('copies a numeric column whole when a null fill has no slot to fill', () => {
      const complete = Table.fromArrays(
        { [BUCKET]: [0, 0, 1, 1], group: ['a', 'b', 'a', 'b'], count: [1, 2, 3, 4] },
        { types: { count: int32() } },
      );

      const dense = densify(complete, { along: BUCKET, by: ['group'], fill: null });

      expect(dense.getChild('count').type).toEqual(int32());
      expect(serialize(dense)).toEqual(serialize(complete));
    });

    test('fills every metric column, leaves grouping columns untouched', () => {
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', m1: 1, m2: 100 },
        { [BUCKET]: 1, group: 'b', m1: 2, m2: 200 },
      ]);

      const dense = densify(sparse, {
        along: BUCKET,
        by: ['group'],
        fill: 0,
      });

      expect(sortRows(serialize(dense), [BUCKET, 'group'])).toEqual([
        { [BUCKET]: 0, group: 'a', m1: 1, m2: 100 },
        { [BUCKET]: 0, group: 'b', m1: 0, m2: 0 },
        { [BUCKET]: 1, group: 'a', m1: 0, m2: 0 },
        { [BUCKET]: 1, group: 'b', m1: 2, m2: 200 },
      ]);
    });

    test('sorts the densified output by `along`', () => {
      // arquero's `cross()` interleaves Cartesian rows in left-then-right
      // order — the left side comes from `alongUniverse.dedupe()`, which
      // preserves first-seen order in the underlying table. When the
      // source data isn't already sorted by the time column (e.g. WITH
      // FILL rows interleaved with real rows, or any query whose
      // ORDER BY didn't include the time column first), the cross-join
      // output is not monotonic. Plot's area/line marks draw in input
      // order, so densify must re-sort.
      const unsorted = Table.fromDocuments([
        { [BUCKET]: 2, group: 'a', value: 20 },
        { [BUCKET]: 0, group: 'a', value: 0 },
        { [BUCKET]: 1, group: 'b', value: 10 },
        { [BUCKET]: 3, group: 'a', value: 30 },
      ]);

      const dense = densify(unsorted, {
        along: BUCKET,
        by: ['group'],
        fill: 0,
      });

      const timestamps = serialize(dense).map((row) => row[BUCKET]);
      expect(timestamps).toEqual([...timestamps].sort((a, b) => Number(a) - Number(b)));
    });

    test('emits a grid row per match when a (bucket, group) pair repeats', () => {
      // A left join emits one row per matching right row; the grid keeps
      // that, so a duplicate key never silently drops a value.
      const duplicated = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: 'a', value: 2 },
        { [BUCKET]: 1, group: 'b', value: 3 },
      ]);

      const dense = densify(duplicated, { along: BUCKET, by: ['group'], fill: 0 });

      expect(serialize(dense)).toEqual([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: 'a', value: 2 },
        { [BUCKET]: 0, group: 'b', value: 0 },
        { [BUCKET]: 1, group: 'a', value: 0 },
        { [BUCKET]: 1, group: 'b', value: 3 },
      ]);
    });

    test('treats a null group as a series, keeping the values it carries', () => {
      // `GROUP BY` collapses nulls into one group, and the rows are already in
      // it — so the null series takes its own readings and is filled elsewhere,
      // like every other series.
      const withNull = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: null, value: 9 },
        { [BUCKET]: 1, group: 'a', value: 2 },
      ]);

      const dense = densify(withNull, { along: BUCKET, by: ['group'], fill: 0 });

      expect(serialize(dense)).toEqual([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: null, value: 9 },
        { [BUCKET]: 1, group: 'a', value: 2 },
        { [BUCKET]: 1, group: null, value: 0 },
      ]);
    });

    test('carries a row the axis cannot place through after the grid', () => {
      // A left join or a UNION total leaves the bucket null. The row is still a
      // measurement, so it follows the grid rather than being dropped — or, as
      // a grid cell, overwritten by the fill.
      const withNull = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: null, group: 'a', value: 9 },
        { [BUCKET]: 1, group: 'b', value: 2 },
      ]);

      const dense = densify(withNull, { along: BUCKET, by: ['group'], fill: 0 });

      expect(serialize(dense)).toEqual([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 0, group: 'b', value: 0 },
        { [BUCKET]: 1, group: 'a', value: 0 },
        { [BUCKET]: 1, group: 'b', value: 2 },
        { [BUCKET]: null, group: 'a', value: 9 },
      ]);
    });

    test('keeps a returned NULL rather than reading it as a gap', () => {
      // `fill` says what an absent cell holds. A cell the query returned as NULL
      // was measured and had no value, which a chart draws as a break — turning
      // it into a 0 would invent a reading.
      const withNulls = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: null },
        { [BUCKET]: 1, group: 'b', value: 2 },
      ]);

      expect(serialize(densify(withNulls, { along: BUCKET, by: ['group'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, group: 'a', value: null },
        { [BUCKET]: 0, group: 'b', value: 0 },
        { [BUCKET]: 1, group: 'a', value: 0 },
        { [BUCKET]: 1, group: 'b', value: 2 },
      ]);
    });

    test('fills a non-numeric column with null, whatever the fill value', () => {
      // A `0` in a string column produced a column of two kinds, which failed
      // the panel on its way back to the database.
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', env: 'prod', value: 1 },
        { [BUCKET]: 1, group: 'b', env: 'dev', value: 2 },
      ]);

      expect(serialize(densify(sparse, { along: BUCKET, by: ['group'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, group: 'a', env: 'prod', value: 1 },
        { [BUCKET]: 0, group: 'b', env: null, value: 0 },
        { [BUCKET]: 1, group: 'a', env: null, value: 0 },
        { [BUCKET]: 1, group: 'b', env: 'dev', value: 2 },
      ]);
    });

    test('fills a numeric dictionary column with the fill value', () => {
      // ClickHouse keeps `LowCardinality` on a function result: `StatusCode = 'Error'`
      // arrives as `Dictionary(UInt8)`.
      const sparse = Table.fromArrays(
        { [BUCKET]: [0, 2 * MINUTE], group: ['a', 'a'], errors: [1, 0] },
        { types: { [BUCKET]: timestamp(TimeUnit.MILLISECOND), errors: dictionary(uint8()) } },
      ).withTimeContext(MINUTE_GRID);
      const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });
      expect({
        type: dense.getChild('errors').type.typeId,
        rows: serialize(dense),
      }).toEqual({
        type: Type.Dictionary,
        rows: [
          { [BUCKET]: 0, group: 'a', errors: 1 },
          { [BUCKET]: MINUTE, group: 'a', errors: 0 },
          { [BUCKET]: 2 * MINUTE, group: 'a', errors: 0 },
        ],
      });
    });

    test('leaves the query scaffold unfilled', () => {
      // The `_time_*` scalars describe the query, not a measurement, so an
      // inserted row carries none of them.
      const sparse = Table.fromArrays({
        [BUCKET]: [0, 1],
        _time_start: [0, 0],
        _time_grain: [1, 1],
        group: ['a', 'b'],
        value: [1, 2],
      });

      expect(serialize(densify(sparse, { along: BUCKET, by: ['group'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, _time_start: 0, _time_grain: 1, group: 'a', value: 1 },
        { [BUCKET]: 0, _time_start: null, _time_grain: null, group: 'b', value: 0 },
        { [BUCKET]: 1, _time_start: null, _time_grain: null, group: 'a', value: 0 },
        { [BUCKET]: 1, _time_start: 0, _time_grain: 1, group: 'b', value: 2 },
      ]);
    });

    test('groups by every column of a multi-column key', () => {
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, region: 'eu', tier: 'a', value: 1 },
        { [BUCKET]: 1, region: 'us', tier: 'b', value: 2 },
      ]);

      const dense = densify(sparse, {
        along: BUCKET,
        by: ['region', 'tier'],
        fill: 0,
      });

      expect(serialize(dense)).toEqual([
        { [BUCKET]: 0, region: 'eu', tier: 'a', value: 1 },
        { [BUCKET]: 0, region: 'us', tier: 'b', value: 0 },
        { [BUCKET]: 1, region: 'eu', tier: 'a', value: 0 },
        { [BUCKET]: 1, region: 'us', tier: 'b', value: 2 },
      ]);
    });

    test('dictionary-encodes a string group column', () => {
      // The grid repeats every group once per bucket, so the group
      // column is low-cardinality by construction.
      const sparse = Table.fromDocuments([
        { [BUCKET]: 0, group: 'a', value: 1 },
        { [BUCKET]: 1, group: 'b', value: 2 },
      ]);

      const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });

      expect(dense.getChild('group').type.typeId).toBe(Type.Dictionary);
      expect([...dense.getChild('group')]).toEqual(['a', 'b', 'a', 'b']);
      // A numeric group column has nothing to gain and keeps its type.
      const numeric = densify(
        Table.fromDocuments([
          { [BUCKET]: 0, code: 1, value: 1 },
          { [BUCKET]: 1, code: 2, value: 2 },
        ]),
        { along: BUCKET, by: ['code'], fill: 0 },
      );
      expect(numeric.getChild('code').type.typeId).not.toBe(Type.Dictionary);
    });

    test('carries per-column metadata onto the grid', () => {
      const sparse = Table.fromArrays(
        { [BUCKET]: [0, 1], group: ['a', 'b'], value: [1, 2] },
        { columnMeta: { value: { label: 'Requests' }, group: { label: 'Group' } } },
      );

      const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });

      expect(dense.columnMeta).toEqual({
        value: { label: 'Requests' },
        group: { label: 'Group' },
      });
    });

    test('refuses to group by the axis it expands along', () => {
      // Two columns of the same name would shadow each other, and the
      // axis would stop reading as ascending.
      const sparse = Table.fromDocuments([{ [BUCKET]: 0, g: 'a', value: 1 }]);
      expect(() => densify(sparse, { along: BUCKET, by: [BUCKET, 'g'], fill: 0 })).toThrow(
        /is also the `along` axis/,
      );
    });

    test('refuses a grid too large to materialize', () => {
      const sparse = Table.fromArrays({
        [BUCKET]: Array.from({ length: 4000 }, (_u, i) => i),
        g: Array.from({ length: 4000 }, (_u, i) => `g${i}`),
        value: Array.from({ length: 4000 }, () => 1),
      });
      expect(() => densify(sparse, { along: BUCKET, by: ['g'], fill: 0 })).toThrow(
        /over the 10000000 cell limit/,
      );
    });

    test('moves a codec column’s bytes without decoding one', () => {
      // `@expr/json_parse` tags a column without touching its bytes, so a
      // payload the tag does not fit is only a problem for whoever reads that
      // row. Densify must not be the one to read it.
      const tagged = Table.fromArrays({
        [BUCKET]: [0, 0, 1],
        g: ['a', 'b', 'a'],
        payload: ['{"x":1}', 'NOT JSON', '{"x":2}'],
      }).withColumnMeta({ payload: { codec: 'json' } });

      const dense = densify(tagged, { along: BUCKET, by: ['g'], fill: null });

      // Read as stored: the bad payload rides through, and the cell the grid
      // added is null.
      expect(Array.from(dense.getChild('payload').toArrow().toArray())).toEqual([
        '{"x":1}',
        'NOT JSON',
        '{"x":2}',
        null,
      ]);
      expect(dense.columnMeta.payload).toEqual({ codec: 'json' });
    });

    test('builds each group column with its own dictionary type instance', () => {
      // `tableToIPC` keys dictionary ids by value-type object identity,
      // so two group columns must not share one instance.
      const sparse = Table.fromArrays(
        { [BUCKET]: [0, 1], region: ['eu', 'us'], tier: ['a', 'b'], v: [1, 2] },
        { types: { region: utf8(), tier: utf8() } },
      );
      const dense = densify(sparse, { along: BUCKET, by: ['region', 'tier'], fill: 0 });
      const ipc = tableToIPC(dense.toArrow(), { format: 'stream' });
      expect(ipc).not.toBeNull();
      const restored = tableFromIPC(ipc!);
      expect([...restored.getChild('region')]).toEqual(['eu', 'us', 'eu', 'us']);
      expect([...restored.getChild('tier')]).toEqual(['a', 'b', 'a', 'b']);
    });

    test('throws when a grouping column is missing from the table', () => {
      const sparse = Table.fromDocuments([{ [BUCKET]: 0, value: 1 }]);

      expect(() => densify(sparse, { along: BUCKET, by: ['missing'], fill: 0 })).toThrow(
        /Grouping column missing not found/,
      );
    });
  });

  describe('without grouping columns', () => {
    test('inserts every bucket the grid has and the rows do not', () => {
      const sparse = bucketedTable({ [BUCKET]: [0, 2 * MINUTE], value: [5, 7] });

      expect(serialize(densify(sparse, { along: BUCKET, by: [], fill: 0 }))).toEqual([
        { [BUCKET]: 0, value: 5 },
        { [BUCKET]: MINUTE, value: 0 },
        { [BUCKET]: 2 * MINUTE, value: 7 },
      ]);
    });

    test('leaves the inserted bucket empty when the fill is null', () => {
      const sparse = bucketedTable({ [BUCKET]: [0, 2 * MINUTE], value: [5, 7] });

      expect(serialize(densify(sparse, { along: BUCKET, by: [], fill: null }))).toEqual([
        { [BUCKET]: 0, value: 5 },
        { [BUCKET]: MINUTE, value: null },
        { [BUCKET]: 2 * MINUTE, value: 7 },
      ]);
    });

    test('passes a table with no grid through untouched', () => {
      // An explicit categorical densify has no universe beyond its rows, so an
      // ungrouped one has nothing to insert.
      const table = Table.fromDocuments([
        { category: 'a', value: 1 },
        { category: 'b', value: null },
      ]);

      expect(densify(table, { along: 'category', by: [], fill: 0 })).toBe(table);
    });
  });

  describe('the bucket grid', () => {
    test('fills every (bucket × series) cell of the grid, not just the observed buckets', () => {
      const sparse = bucketedTable({
        [BUCKET]: [0, 0, 2 * MINUTE],
        svc: ['a', 'b', 'a'],
        value: [1, 2, 3],
      });

      expect(serialize(densify(sparse, { along: BUCKET, by: ['svc'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, svc: 'a', value: 1 },
        { [BUCKET]: 0, svc: 'b', value: 2 },
        { [BUCKET]: MINUTE, svc: 'a', value: 0 },
        { [BUCKET]: MINUTE, svc: 'b', value: 0 },
        { [BUCKET]: 2 * MINUTE, svc: 'a', value: 3 },
        { [BUCKET]: 2 * MINUTE, svc: 'b', value: 0 },
      ]);
    });

    test('grids a shifted series over the window its own rows cover', () => {
      // A `previous_period` query returns rows on the earlier window; its grid
      // has to be that window's, or every bucket it holds would read as a gap.
      const effective = { start: -3 * MINUTE, end: 0 };
      const shifted = bucketedTable(
        { [BUCKET]: [-3 * MINUTE], value: [4] },
        {
          window: { start: 0, end: 3 * MINUTE },
          effective,
          shiftMs: 3 * MINUTE,
          timezone: 'UTC',
          buckets: { column: BUCKET, interval: { value: 1, unit: 'minutes' } },
        },
      );

      expect(serialize(densify(shifted, { along: BUCKET, by: [], fill: 0 }))).toEqual([
        { [BUCKET]: -3 * MINUTE, value: 4 },
        { [BUCKET]: -2 * MINUTE, value: 0 },
        { [BUCKET]: -MINUTE, value: 0 },
      ]);
    });

    test('keeps a row whose bucket sits outside the grid', () => {
      const sparse = bucketedTable({ [BUCKET]: [0, 5 * MINUTE], value: [1, 9] });

      expect(serialize(densify(sparse, { along: BUCKET, by: [], fill: 0 }))).toEqual([
        { [BUCKET]: 0, value: 1 },
        { [BUCKET]: MINUTE, value: 0 },
        { [BUCKET]: 2 * MINUTE, value: 0 },
        { [BUCKET]: 5 * MINUTE, value: 9 },
      ]);
    });

    test('leaves an empty result empty', () => {
      // A wall of fill values would stand in for a query that returned nothing,
      // where the block has an empty state to render instead.
      const empty = bucketedTable({ [BUCKET]: [], svc: [], value: [] });

      expect(densify(empty, { along: BUCKET, by: ['svc'], fill: 0 })).toBe(empty);
      expect(densify(empty, { along: BUCKET, by: [], fill: 0 })).toBe(empty);
    });

    test('grids along an explicit column from the rows, not from the bucket grid', () => {
      // A categorical densify names a column the context does not bucket on, so
      // the rows stay the only universe — the time grid says nothing about it.
      const sparse = bucketedTable({
        [BUCKET]: [0, 0],
        svc: ['a', 'b'],
        status: ['200', '500'],
        value: [1, 2],
      });

      expect(serialize(densify(sparse, { along: 'svc', by: ['status'], fill: 0 }))).toEqual([
        { [BUCKET]: 0, svc: 'a', status: '200', value: 1 },
        { [BUCKET]: null, svc: 'a', status: '500', value: 0 },
        { [BUCKET]: null, svc: 'b', status: '200', value: 0 },
        { [BUCKET]: 0, svc: 'b', status: '500', value: 2 },
      ]);
    });

    test('keeps a returned NULL on an ungrouped grid too', () => {
      const sparse = bucketedTable({ [BUCKET]: [0, 2 * MINUTE], value: [null, 7] });

      expect(serialize(densify(sparse, { along: BUCKET, by: [], fill: 0 }))).toEqual([
        { [BUCKET]: 0, value: null },
        { [BUCKET]: MINUTE, value: 0 },
        { [BUCKET]: 2 * MINUTE, value: 7 },
      ]);
    });

    test('hands back the same table when the rows already cover the grid', () => {
      // Rebuilding would mint a new `Table`, and the query cache keys external
      // tables on that identity — an unchanged result must stay cache-equal.
      const dense = bucketedTable({ [BUCKET]: [0, MINUTE, 2 * MINUTE], value: [1, 2, 3] });

      expect(densify(dense, { along: BUCKET, by: [], fill: 0 })).toBe(dense);
    });

    test('keeps every column at the type its source had', () => {
      // A metric read back as a float would break the shift that re-bases a
      // comparison series, and an all-null column typed from its values alone
      // would come back as `Null`.
      const sparse = Table.fromArrays(
        { [BUCKET]: [0], _ts: [5], svc: ['a'], value: [1] },
        {
          types: {
            [BUCKET]: timestamp(TimeUnit.MILLISECOND),
            _ts: timestamp(TimeUnit.MILLISECOND),
          },
        },
      ).withTimeContext({ ...MINUTE_GRID, timestampColumn: '_ts' });

      const dense = densify(sparse, { along: BUCKET, by: [], fill: 0 });

      expect(dense.getChild('_ts').type.typeId).toBe(Type.Timestamp);
      expect(dense.getChild(BUCKET).type.typeId).toBe(Type.Timestamp);
      expect(dense.getChild('svc').type.typeId).toBe(sparse.getChild('svc').type.typeId);
    });

    test('renders sparse rather than failing when the grid is enormous', () => {
      // A clamped resolution can describe far more buckets than the chart it
      // feeds; drawing the rows it has beats failing the panel.
      const wide = { start: 0, end: 200_000 * MINUTE };
      const sparse = bucketedTable(
        { [BUCKET]: [0, MINUTE], value: [1, 2] },
        {
          window: wide,
          effective: wide,
          shiftMs: 0,
          timezone: 'UTC',
          buckets: { column: BUCKET, interval: { value: 1, unit: 'minutes' } },
        },
      );

      expect(serialize(densify(sparse, { along: BUCKET, by: [], fill: 0 }))).toEqual([
        { [BUCKET]: 0, value: 1 },
        { [BUCKET]: MINUTE, value: 2 },
      ]);
    });
  });
});

describe('nested (table-codec) metric columns', () => {
  test('an empty nested table is returned rather than refused', () => {
    // A table's spark cell lifts a row with no series to a zero-row sub-table.
    // It has nothing to fill, and its empty state is what should render.
    const empty = nestTable(
      Table.fromArrays({ [BUCKET]: [1, 2], svc: ['a', 'a'], sid: ['x', 'y'], v: [1, 2] }),
      [BUCKET, 'svc'],
      'series',
    ).filter(() => false);
    expect(densify(empty, { along: BUCKET, by: ['svc'], fill: 0 })).toBe(empty);
  });

  test('densify refuses a nested column with the authored remedy', () => {
    const nested = nestTable(
      Table.fromArrays({
        [BUCKET]: [1, 2],
        svc: ['a', 'a'],
        sid: ['x', 'y'],
        v: [1, 2],
      }),
      [BUCKET, 'svc'],
      'series',
    );
    expect(() => densify(nested, { along: BUCKET, by: ['svc'], fill: 0 })).toThrow(
      'densify the flat series before @expr/nest, or unnest it first',
    );
  });
});

describe('the time context', () => {
  test('rides through the grid on the table’s metadata', () => {
    const sparse = bucketedTable({
      [BUCKET]: [0, MINUTE],
      group: ['a', 'b'],
      value: [1, 2],
    });
    const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });
    expect(dense.meta.time).toEqual(sparse.meta.time);
  });

  test('leaves a pointer column null on a gap row rather than filling it', () => {
    // A grid cell with no real row was never measured, so the per-row timestamp
    // beside the bucket has no instant to carry — 0 would read as the epoch.
    const sparse = bucketedTable({
      [BUCKET]: [0, MINUTE],
      _ts: [5, MINUTE + 15],
      group: ['a', 'b'],
      value: [1, 2],
    }).withTimeContext({ ...MINUTE_GRID, timestampColumn: '_ts' });
    const dense = densify(sparse, { along: BUCKET, by: ['group'], fill: 0 });
    expect(sortRows(serialize(dense), [BUCKET, 'group'])).toEqual([
      { [BUCKET]: 0, _ts: 5, group: 'a', value: 1 },
      { [BUCKET]: 0, _ts: null, group: 'b', value: 0 },
      { [BUCKET]: MINUTE, _ts: null, group: 'a', value: 0 },
      { [BUCKET]: MINUTE, _ts: MINUTE + 15, group: 'b', value: 2 },
      { [BUCKET]: 2 * MINUTE, _ts: null, group: 'a', value: 0 },
      { [BUCKET]: 2 * MINUTE, _ts: null, group: 'b', value: 0 },
    ]);
  });

  test('names the axis column in the error when it is not there', () => {
    const table = Table.fromDocuments([{ value: 1 }]);
    expect(() => densify(table, { along: BUCKET, by: [], fill: 0 })).toThrow(
      `densify: axis column "${BUCKET}" not found in table`,
    );
  });
});
