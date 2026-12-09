import { describe, expect, test } from 'vitest';
import { field, float64, int32, struct, uint64, utf8 } from '@uwdata/flechette';
import { Column } from '@noemata/table/column.ts';
import {
  GRAIN_SERIES,
  GRAIN_WINDOW,
  grainColumn,
  isGrainType,
  isPairType,
  pairColumn,
  PAIR_BACKGROUND,
  PAIR_FOREGROUND,
  unpackGrain,
  unpackPair,
} from '@noemata/table/pair.ts';

describe('isPairType', () => {
  test('a foreground/background struct is a pair', () => {
    const type = struct([field(PAIR_FOREGROUND, float64()), field(PAIR_BACKGROUND, float64())]);
    expect(isPairType(type)).toBe(true);
  });

  // The shape is the whole contract, so a ClickHouse `Tuple(foreground …,
  // background …)` read straight off a query is a pair with nothing stamped.
  test('field types need not match', () => {
    const type = struct([field(PAIR_FOREGROUND, float64()), field(PAIR_BACKGROUND, utf8())]);
    expect(isPairType(type)).toBe(true);
  });

  test('a plain column is not a pair', () => {
    expect(isPairType(float64())).toBe(false);
  });

  test('another struct is not a pair', () => {
    const type = struct([field('lat', float64()), field('lon', float64())]);
    expect(isPairType(type)).toBe(false);
  });

  test('the fields must be in order, and only those two', () => {
    expect(
      isPairType(struct([field(PAIR_BACKGROUND, float64()), field(PAIR_FOREGROUND, float64())])),
    ).toBe(false);
    expect(
      isPairType(
        struct([
          field(PAIR_FOREGROUND, float64()),
          field(PAIR_BACKGROUND, float64()),
          field('delta', float64()),
        ]),
      ),
    ).toBe(false);
  });
});

describe('pairColumn', () => {
  test('zips two columns into a pair the type guard recognises', () => {
    const paired = pairColumn(
      Column.fromArray([90, 110], int32()),
      Column.fromArray([70, 95], int32()),
    );

    expect(isPairType(paired.type)).toBe(true);
    expect([...paired]).toEqual([
      { foreground: 90, background: 70 },
      { foreground: 110, background: 95 },
    ]);
  });

  // A shifted window with no rows in a trailing bucket comes back short.
  // Padding keeps row i against row i rather than sliding later rows onto the
  // wrong background.
  test('pads a short side with null instead of misaligning', () => {
    const paired = pairColumn(
      Column.fromArray([90, 110, 120], int32()),
      Column.fromArray([70], int32()),
      3,
    );

    expect([...paired]).toEqual([
      { foreground: 90, background: 70 },
      { foreground: 110, background: null },
      { foreground: 120, background: null },
    ]);
  });

  test('carries the foreground’s metadata onto the pair', () => {
    const foreground = Column.fromArray([1], int32(), { unit: 'byte' });
    expect(pairColumn(foreground, Column.fromArray([2], int32())).meta).toEqual({ unit: 'byte' });
  });

  test('preserves bigint extraction through nested pair and grain columns', () => {
    const foreground = Column.fromArray([100n], uint64());
    const background = Column.fromArray([80n], uint64());
    const window = pairColumn(foreground, background);
    const series = pairColumn(foreground, background);
    const unpacked = unpackGrain(grainColumn(window, series))!;

    expect(unpackPair(unpacked.window)!.foreground.raw(0)).toBe(100n);
    expect(unpackPair(unpacked.window)!.background.raw(0)).toBe(80n);
    expect(unpackPair(unpacked.series)!.foreground.raw(0)).toBe(100n);
    expect(unpackPair(unpacked.series)!.background.raw(0)).toBe(80n);
  });
});

describe('unpackPair', () => {
  test('splits a pair back into two plain columns', () => {
    const unpacked = unpackPair(
      pairColumn(Column.fromArray([90, 110], int32()), Column.fromArray([70, 95], int32())),
    );

    expect(unpacked).toBeDefined();
    expect([...unpacked!.foreground]).toEqual([90, 110]);
    expect([...unpacked!.background]).toEqual([70, 95]);
    expect(isPairType(unpacked!.foreground.type)).toBe(false);
  });

  test('both halves inherit the pair’s metadata — one metric, measured twice', () => {
    const paired = pairColumn(
      Column.fromArray([1], float64(), { unit: 'second' }),
      Column.fromArray([2], float64()),
    );
    const unpacked = unpackPair(paired)!;

    expect(unpacked.foreground.meta).toEqual({ unit: 'second' });
    expect(unpacked.background.meta).toEqual({ unit: 'second' });
  });

  test('a null on either side reads as null', () => {
    const unpacked = unpackPair(
      pairColumn(Column.fromArray([null, 5], int32()), Column.fromArray([3, null], int32())),
    )!;

    expect([...unpacked.foreground]).toEqual([null, 5]);
    expect([...unpacked.background]).toEqual([3, null]);
  });

  test('a plain column is not a pair', () => {
    expect(unpackPair(Column.fromArray([1, 2], int32()))).toBeUndefined();
    expect(unpackPair(Column.fromArray(['a'], utf8()))).toBeUndefined();
  });
});

describe('grainColumn / unpackGrain', () => {
  // The window reading is constant, so its row 0 broadcasts to every bucket;
  // the series varies per bucket. `unpackGrain` recovers each as a plain column.
  test('folds a constant window and a per-bucket series into one struct', () => {
    const grain = grainColumn(
      Column.fromArray([100], int32()),
      Column.fromArray([90, 110], int32()),
    );

    expect(isGrainType(grain.type)).toBe(true);
    expect([...grain]).toEqual([
      { [GRAIN_WINDOW]: 100, [GRAIN_SERIES]: 90 },
      { [GRAIN_WINDOW]: 100, [GRAIN_SERIES]: 110 },
    ]);

    const unpacked = unpackGrain(grain)!;
    expect([...unpacked.window]).toEqual([100, 100]);
    expect([...unpacked.series]).toEqual([90, 110]);
  });

  // Each grain can itself be a pair; the struct nests grain outside, pair inside.
  test('carries a pair at each grain', () => {
    const window = pairColumn(Column.fromArray([100]), Column.fromArray([80]));
    const series = pairColumn(Column.fromArray([90, 110]), Column.fromArray([70, 95]));
    const grain = grainColumn(window, series);

    const unpacked = unpackGrain(grain)!;
    expect(isPairType(unpacked.window.type)).toBe(true);
    expect(isPairType(unpacked.series.type)).toBe(true);
    expect(unpackPair(unpacked.window)!.background.raw(0)).toBe(80);
    expect([...unpackPair(unpacked.series)!.foreground]).toEqual([90, 110]);
  });

  test('a pair is not a grain, and a grain is not a pair', () => {
    const grain = grainColumn(Column.fromArray([1], int32()), Column.fromArray([1, 2], int32()));
    const pair = pairColumn(Column.fromArray([1]), Column.fromArray([2]));
    expect(isPairType(grain.type)).toBe(false);
    expect(isGrainType(pair.type)).toBe(false);
    expect(unpackGrain(pair)).toBeUndefined();
    expect(unpackGrain(Column.fromArray([1, 2], int32()))).toBeUndefined();
  });
});
